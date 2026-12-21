import type {
  AssetOptimizationPreference,
  GlobalOptimizationSettings,
  OptimizationChoice,
  OptimizationSettings,
} from '../pluginId';

export interface UploadAssetEntry {
  assetId: string;
  assetName: string;
  width?: number;
  height?: number;
  actionsContainer: HTMLElement;
  footerHost?: HTMLElement;
}

export interface StagedUploadFile {
  assetId: string;
  file: File;
  previewUrl: string;
  isImage: boolean;
  width?: number;
  height?: number;
}

const DEFAULT_GLOBAL_SETTINGS: GlobalOptimizationSettings = {
  defaultChoice: 'global',
  defaultMode: 'webp',
  webpQuality: 82,
  jpegQuality: 80,
  pngCompressionLevel: 9,
};

let globalSettings: GlobalOptimizationSettings = { ...DEFAULT_GLOBAL_SETTINGS };
const assetPreferencesById = new Map<string, AssetOptimizationPreference>();
const assetNamesById = new Map<string, string>();
const assetDimensionsById = new Map<string, { width: number; height: number }>();
const FILE_KEY_PREFERENCE_TTL_MS = 30_000;
const assetPreferencesByFileKey = new Map<
  string,
  { preference: AssetOptimizationPreference; expiresAt: number }
>();

const pruneExpiredFileKeyPreferences = (now = Date.now()) => {
  for (const [key, entry] of assetPreferencesByFileKey.entries()) {
    if (entry.expiresAt <= now) {
      assetPreferencesByFileKey.delete(key);
    }
  }
};

const consumeFileKeyPreference = (key: string): AssetOptimizationPreference | undefined => {
  const entry = assetPreferencesByFileKey.get(key);
  if (!entry) return undefined;
  assetPreferencesByFileKey.delete(key);
  if (entry.expiresAt <= Date.now()) return undefined;
  return entry.preference;
};

let cards: UploadAssetEntry[] = [];
let cardsSnapshot: UploadAssetEntry[] = [];
let stagedFiles: StagedUploadFile[] = [];
let stagedFilesSnapshot: StagedUploadFile[] = [];
let stagedConfirmCallback: (() => void) | null = null;
let stagedCancelCallback: (() => void) | null = null;

const listeners = new Set<() => void>();
let dialogElement: HTMLElement | null = null;
let editingAssetId: string | null = null;
let draftPreference: AssetOptimizationPreference | null = null;

const STABLE_EMPTY_DRAFT: AssetOptimizationPreference = Object.freeze({
  choice: 'global',
  custom: undefined,
});

let fetchPatched = false;
let xhrPatched = false;
let storeVersion = 0;

export const buildFileKey = (name: string, size: number, lastModified: number) =>
  `${name}::${size}::${lastModified}`;

const notify = () => {
  storeVersion += 1;
  listeners.forEach((listener) => listener());
};

export const getUploadStoreVersion = () => storeVersion;

export const subscribeUploadAssets = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const getUploadAssetCards = () => cardsSnapshot;

export const getStagedUploadFiles = () => stagedFilesSnapshot;

export const getGlobalSettings = () => globalSettings;

export const setGlobalSettings = (settings: GlobalOptimizationSettings) => {
  globalSettings = settings;
  notify();
};

export const createCustomFromGlobal = (): OptimizationSettings => ({
  mode: globalSettings.defaultMode,
  webpQuality: globalSettings.webpQuality,
  jpegQuality: globalSettings.jpegQuality,
  pngCompressionLevel: globalSettings.pngCompressionLevel,
  maxWidth: 0,
  maxHeight: 0,
});

export const createCustomForAsset = (assetId: string): OptimizationSettings => {
  const dimensions = assetDimensionsById.get(assetId);
  const base = createCustomFromGlobal();

  return {
    ...base,
    maxWidth: dimensions?.width ?? base.maxWidth,
    maxHeight: dimensions?.height ?? base.maxHeight,
  };
};

export const getAssetDimensions = (assetId: string) => assetDimensionsById.get(assetId);

export const createDefaultPreference = (): AssetOptimizationPreference => {
  const choice = globalSettings.defaultChoice;

  return {
    choice,
    custom: choice === 'custom' ? createCustomFromGlobal() : undefined,
  };
};

export const getAssetPreference = (assetId: string): AssetOptimizationPreference => {
  return assetPreferencesById.get(assetId) ?? createDefaultPreference();
};

export const setAssetPreference = (assetId: string, preference: AssetOptimizationPreference) => {
  assetPreferencesById.set(assetId, preference);
  notify();
};

export const setAssetChoiceDirect = (assetId: string, choice: OptimizationChoice) => {
  const existing = getAssetPreference(assetId);
  const next: AssetOptimizationPreference = {
    choice,
    custom: choice === 'custom' ? (existing.custom ?? createCustomForAsset(assetId)) : undefined,
  };
  assetPreferencesById.set(assetId, next);
  notify();
};

export const updateAssetCustomDirect = (assetId: string, patch: Partial<OptimizationSettings>) => {
  const existing = getAssetPreference(assetId);
  const base = existing.custom ?? createCustomForAsset(assetId);
  assetPreferencesById.set(assetId, {
    choice: 'custom',
    custom: { ...base, ...patch },
  });
  notify();
};

export const setAllStagedChoice = (choice: 'global' | 'original') => {
  stagedFiles.forEach((entry) => {
    if (!entry.isImage) return;
    assetPreferencesById.set(entry.assetId, { choice, custom: undefined });
  });
  notify();
};

export const registerAsset = (
  assetId: string,
  assetName: string,
  dimensions?: { width: number; height: number }
) => {
  if (!assetPreferencesById.has(assetId)) {
    assetPreferencesById.set(assetId, createDefaultPreference());
  }

  assetNamesById.set(assetId, assetName);

  if (dimensions?.width && dimensions?.height) {
    assetDimensionsById.set(assetId, dimensions);
  }
};

export const isOptimizableImageFile = (file: File) => {
  if (file.type && /^image\/(jpeg|jpg|png|webp|gif|bmp|tiff|heic|heif)$/i.test(file.type)) {
    return true;
  }
  return /\.(jpe?g|png|webp|gif|bmp|tiff?|heic|heif)$/i.test(file.name);
};

export const openStagedUploadModal = (
  files: File[],
  onConfirm: () => void,
  onCancel: () => void
) => {
  stagedFiles.forEach((entry) => {
    if (entry.previewUrl) {
      URL.revokeObjectURL(entry.previewUrl);
    }
  });

  stagedConfirmCallback = onConfirm;
  stagedCancelCallback = onCancel;

  stagedFiles = files.map((file) => {
    const assetId = crypto.randomUUID();
    const isImage = isOptimizableImageFile(file);
    const previewUrl = isImage ? URL.createObjectURL(file) : '';
    registerAsset(assetId, file.name);
    return { assetId, file, previewUrl, isImage };
  });
  stagedFilesSnapshot = stagedFiles.slice();
  notify();
};

export const updateStagedFileDimensions = (assetId: string, width: number, height: number) => {
  if (!width || !height) return;
  assetDimensionsById.set(assetId, { width, height });

  let changed = false;
  stagedFiles = stagedFiles.map((entry) => {
    if (entry.assetId === assetId && (entry.width !== width || entry.height !== height)) {
      changed = true;
      return { ...entry, width, height };
    }
    return entry;
  });

  if (changed) {
    stagedFilesSnapshot = stagedFiles.slice();
    notify();
  }
};

const cleanupStagedFiles = () => {
  stagedFiles.forEach((entry) => {
    if (entry.previewUrl) {
      URL.revokeObjectURL(entry.previewUrl);
    }
  });
  stagedFiles = [];
  stagedFilesSnapshot = [];
  editingAssetId = null;
  draftPreference = null;
};

export const confirmStagedUpload = () => {
  const expiresAt = Date.now() + FILE_KEY_PREFERENCE_TTL_MS;
  stagedFiles.forEach((entry) => {
    const preference = getAssetPreference(entry.assetId);
    assetPreferencesByFileKey.set(
      buildFileKey(entry.file.name, entry.file.size, entry.file.lastModified),
      { preference: structuredClone(preference), expiresAt }
    );
  });

  const confirm = stagedConfirmCallback;
  stagedConfirmCallback = null;
  stagedCancelCallback = null;
  cleanupStagedFiles();
  notify();
  confirm?.();
};

export const cancelStagedUpload = () => {
  const cancel = stagedCancelCallback;
  stagedConfirmCallback = null;
  stagedCancelCallback = null;
  stagedFiles.forEach((entry) => {
    assetPreferencesByFileKey.delete(
      buildFileKey(entry.file.name, entry.file.size, entry.file.lastModified)
    );
  });
  cleanupStagedFiles();
  notify();
  cancel?.();
};

export const getUploadDialogElement = () => dialogElement;

export const setUploadDialogElement = (element: HTMLElement | null) => {
  dialogElement = element;
  notify();
};

export const getEditingAssetId = () => editingAssetId;

export const getDraftPreference = (): AssetOptimizationPreference => {
  if (draftPreference) {
    return draftPreference;
  }

  return STABLE_EMPTY_DRAFT;
};

export const openAssetEditor = (assetId: string) => {
  editingAssetId = assetId;
  draftPreference = structuredClone(getAssetPreference(assetId));

  if (draftPreference.choice === 'custom') {
    const seeded = createCustomForAsset(assetId);
    const current = draftPreference.custom ?? seeded;

    draftPreference.custom = {
      ...current,
      maxWidth: typeof current.maxWidth === 'number' ? current.maxWidth : seeded.maxWidth,
      maxHeight: typeof current.maxHeight === 'number' ? current.maxHeight : seeded.maxHeight,
    };
  }

  notify();
};

export const closeAssetEditor = () => {
  editingAssetId = null;
  draftPreference = null;
  notify();
};

export const setDraftChoice = (choice: OptimizationChoice) => {
  if (!draftPreference) {
    draftPreference = createDefaultPreference();
  }

  draftPreference = {
    choice,
    custom:
      choice === 'custom'
        ? (draftPreference.custom ?? createCustomForAsset(editingAssetId ?? ''))
        : undefined,
  };
  notify();
};

export const setDraftCustom = (custom: OptimizationSettings) => {
  if (!draftPreference) {
    draftPreference = createDefaultPreference();
  }

  draftPreference = {
    choice: 'custom',
    custom,
  };
  notify();
};

export const saveAssetEditor = () => {
  if (editingAssetId && draftPreference) {
    setAssetPreference(editingAssetId, structuredClone(draftPreference));
  }
  closeAssetEditor();
};

const cardsEqual = (left: UploadAssetEntry[], right: UploadAssetEntry[]) => {
  if (left.length !== right.length) {
    return false;
  }

  return left.every(
    (entry, index) =>
      entry.assetId === right[index]?.assetId &&
      entry.assetName === right[index]?.assetName &&
      entry.width === right[index]?.width &&
      entry.height === right[index]?.height &&
      entry.actionsContainer === right[index]?.actionsContainer &&
      entry.footerHost === right[index]?.footerHost
  );
};

export const setUploadAssetCards = (nextCards: UploadAssetEntry[]) => {
  if (cardsEqual(cards, nextCards)) {
    return;
  }

  cards = nextCards;
  cardsSnapshot = nextCards.slice();
  notify();
};

export const clearUploadSession = () => {
  if (stagedFiles.length > 0) {
    return;
  }

  assetPreferencesById.clear();
  pruneExpiredFileKeyPreferences();
  assetNamesById.clear();
  assetDimensionsById.clear();
  cards = [];
  cardsSnapshot = [];
  editingAssetId = null;
  draftPreference = null;
  dialogElement = null;
  notify();
};

const normalizeName = (value: string) => value.trim().toLowerCase();

const namesMatch = (left: string, right: string) => normalizeName(left) === normalizeName(right);

const findPreferenceByAssetName = (
  name: string,
  file: File
): AssetOptimizationPreference | undefined => {
  for (const [assetId, assetName] of assetNamesById.entries()) {
    if (!namesMatch(assetName, name) && !namesMatch(assetName, file.name)) {
      continue;
    }

    const preference = assetPreferencesById.get(assetId);

    if (preference) {
      return preference;
    }
  }

  return undefined;
};

const findCardForFile = (
  file: File,
  parsed: Record<string, unknown>,
  index: number,
  batchSize: number
) => {
  if (batchSize > 1 && batchSize === cardsSnapshot.length) {
    return cardsSnapshot[index];
  }

  const candidates = [String(parsed.name ?? ''), file.name].filter(Boolean);

  for (const candidate of candidates) {
    const card = cardsSnapshot.find((entry) => namesMatch(entry.assetName, candidate));

    if (card) {
      return card;
    }
  }

  return undefined;
};

const resolvePreferenceForFile = (
  file: File,
  parsed: Record<string, unknown>,
  index: number,
  batchSize: number
): AssetOptimizationPreference => {
  pruneExpiredFileKeyPreferences();

  const fileKey = buildFileKey(file.name, file.size, file.lastModified);
  const parsedName = String(parsed.name ?? file.name);
  const parsedFileKey = buildFileKey(parsedName, file.size, file.lastModified);

  const card = findCardForFile(file, parsed, index, batchSize);
  if (card) {
    const byCard = assetPreferencesById.get(card.assetId);
    if (byCard) {
      assetPreferencesByFileKey.delete(fileKey);
      assetPreferencesByFileKey.delete(parsedFileKey);
      return byCard;
    }
  }

  const assetId = parsed.optimizerAssetId;
  if (typeof assetId === 'string') {
    const byId = assetPreferencesById.get(assetId);
    if (byId) {
      assetPreferencesByFileKey.delete(fileKey);
      assetPreferencesByFileKey.delete(parsedFileKey);
      return byId;
    }
  }

  const byFileKey = consumeFileKeyPreference(fileKey);
  if (byFileKey) {
    return byFileKey;
  }

  const byParsedFileKey = consumeFileKeyPreference(parsedFileKey);
  if (byParsedFileKey) {
    return byParsedFileKey;
  }

  const byName = findPreferenceByAssetName(parsedName, file);
  if (byName) {
    return byName;
  }

  if (parsed.optimizationChoice) {
    return {
      choice: parsed.optimizationChoice as OptimizationChoice,
      custom: parsed.optimizationCustom as OptimizationSettings | undefined,
    };
  }

  return createDefaultPreference();
};

const buildFileInfoPayload = (
  parsed: Record<string, unknown>,
  preference: AssetOptimizationPreference
) => {
  const payload: Record<string, unknown> = {
    ...parsed,
    optimizationChoice: preference.choice,
  };

  if (preference.choice === 'custom' && preference.custom) {
    payload.optimizationCustom = preference.custom;
  } else {
    delete payload.optimizationCustom;
  }

  delete payload.optimizationMode;

  return payload;
};

const UPLOAD_ENDPOINT = /(?:^|\/)upload(?:\/files(?:\/[^/]+\/replace)?|\/unstable\/stream)?$/;

const isMediaUploadRequest = (url: string, method?: string) => {
  if (method?.toUpperCase() !== 'POST') {
    return false;
  }

  try {
    const parsed = new URL(url, window.location.origin);
    const allowedOrigins = new Set([window.location.origin]);
    const backendURL = (window as unknown as { strapi?: { backendURL?: string } }).strapi
      ?.backendURL;
    if (backendURL) {
      try {
        allowedOrigins.add(new URL(backendURL, window.location.origin).origin);
      } catch {
        // Ignore invalid backendURL; keep window.location.origin only.
      }
    }
    if (!allowedOrigins.has(parsed.origin)) {
      return false;
    }
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return UPLOAD_ENDPOINT.test(pathname);
  } catch {
    return false;
  }
};

const transformUploadFormData = (sourceFormData: FormData): FormData => {
  const nextFormData = new FormData();
  const files: File[] = [];
  const fileInfos: string[] = [];

  sourceFormData.forEach((value, key) => {
    if (key === 'files' && value instanceof File) {
      files.push(value);
    } else if (key === 'fileInfo' && typeof value === 'string') {
      fileInfos.push(value);
    }
  });

  if (files.length === 0) {
    return sourceFormData;
  }

  const preferencesPayload: Array<{
    assetId?: string;
    fileName: string;
    preference: AssetOptimizationPreference;
  }> = [];

  files.forEach((file, index) => {
    nextFormData.append('files', file);

    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(fileInfos[index] ?? '{}') as Record<string, unknown>;
    } catch {
      parsed = {};
    }

    const card = findCardForFile(file, parsed, index, files.length);

    let assetId = parsed.optimizerAssetId as string | undefined;
    if (!assetId && card) {
      assetId = card.assetId;
    }

    if (!assetId) {
      const name = String(parsed.name ?? file.name);
      for (const [id, assetName] of assetNamesById.entries()) {
        if (namesMatch(assetName, name) || namesMatch(assetName, file.name)) {
          assetId = id;
          break;
        }
      }
    }

    if (assetId) {
      parsed.optimizerAssetId = assetId;
    }

    const preference = resolvePreferenceForFile(file, parsed, index, files.length);

    preferencesPayload.push({
      assetId,
      fileName: file.name,
      preference,
    });

    nextFormData.append('fileInfo', JSON.stringify(buildFileInfoPayload(parsed, preference)));
  });

  nextFormData.append('imageOptimizerPreferences', JSON.stringify(preferencesPayload));

  sourceFormData.forEach((value, key) => {
    if (key !== 'files' && key !== 'fileInfo') {
      nextFormData.append(key, value);
    }
  });

  return nextFormData;
};

export const patchUploadXHR = () => {
  if (xhrPatched || typeof window === 'undefined' || typeof XMLHttpRequest === 'undefined') {
    return;
  }

  xhrPatched = true;
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest & { __optimizerMethod?: string; __optimizerUrl?: string },
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    this.__optimizerMethod = method;
    this.__optimizerUrl = typeof url === 'string' ? url : url.href;
    return (originalOpen as (...args: unknown[]) => void).apply(this, [method, url, ...rest]);
  };

  XMLHttpRequest.prototype.send = function (
    this: XMLHttpRequest & { __optimizerMethod?: string; __optimizerUrl?: string },
    body?: Document | XMLHttpRequestBodyInit | null
  ) {
    if (
      this.__optimizerUrl &&
      isMediaUploadRequest(this.__optimizerUrl, this.__optimizerMethod) &&
      body instanceof FormData
    ) {
      return originalSend.call(this, transformUploadFormData(body));
    }

    return originalSend.call(this, body);
  };
};

export const patchUploadFetch = () => {
  patchUploadXHR();

  if (fetchPatched || typeof window === 'undefined') {
    return;
  }

  fetchPatched = true;
  const originalFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? request?.method;
    const body = init?.body ?? request?.body;

    if (isMediaUploadRequest(url, method) && body instanceof FormData) {
      return originalFetch(input, {
        ...init,
        method: method ?? init?.method ?? 'POST',
        body: transformUploadFormData(body),
      });
    }

    return originalFetch(input, init);
  };
};

export const isPreferenceCustomized = (assetId: string) => {
  const current = getAssetPreference(assetId);
  const defaults = createDefaultPreference();

  return JSON.stringify(current) !== JSON.stringify(defaults);
};
