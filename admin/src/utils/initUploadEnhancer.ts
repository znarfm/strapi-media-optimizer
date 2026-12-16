import { createRoot, type Root } from 'react-dom/client';
import React from 'react';
import { UploadEnhancerRoot } from '../components/BridgeProviders';
import { PLUGIN_ID } from '../pluginId';
import {
  clearUploadSession,
  getEditingAssetId,
  getStagedUploadFiles,
  isOptimizableImageFile,
  openStagedUploadModal,
  patchUploadFetch,
  registerAsset,
  setGlobalSettings,
  setUploadAssetCards,
  setUploadDialogElement,
  type UploadAssetEntry,
} from './uploadAssetStore';

let bridgeRoot: Root | null = null;
let bridgeHost: HTMLElement | null = null;
let mountedContainer: Element | null = null;
let started = false;

const approvedFiles = new WeakSet<File>();

const isBatchApproved = (files: File[]) =>
  files.length > 0 && files.every((file) => approvedFiles.has(file));

const markBatchApproved = (files: File[]) => {
  files.forEach((file) => approvedFiles.add(file));
};

const getAuthToken = (): string | null => {
  for (const storage of [localStorage, sessionStorage]) {
    const fromStorage = storage.getItem('jwtToken');
    if (fromStorage) {
      try {
        return JSON.parse(fromStorage) as string;
      } catch {
        return fromStorage;
      }
    }
  }

  const match = document.cookie.match(/(?:^|;\s*)jwtToken=([^;]+)/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
};

let globalSettingsLoaded = false;

export const loadGlobalSettings = async () => {
  try {
    const backendURL = (window as unknown as { strapi?: { backendURL?: string } }).strapi
      ?.backendURL;
    if (!backendURL) {
      return;
    }

    const token = getAuthToken();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const response = await fetch(`${backendURL}/${PLUGIN_ID}/default-mode`, { headers });
    if (!response.ok) {
      return;
    }

    const json = (await response.json()) as {
      data?: {
        defaultChoice?: 'original' | 'global' | 'custom';
        defaultMode?: 'webp' | 'compress';
        webpQuality?: number;
        jpegQuality?: number;
        pngCompressionLevel?: number;
      };
      defaultChoice?: 'original' | 'global' | 'custom';
      defaultMode?: 'webp' | 'compress';
      webpQuality?: number;
      jpegQuality?: number;
      pngCompressionLevel?: number;
    };

    const data = json.data ?? json;

    setGlobalSettings({
      defaultChoice: data.defaultChoice ?? 'global',
      defaultMode: data.defaultMode ?? 'webp',
      webpQuality: data.webpQuality ?? 82,
      jpegQuality: data.jpegQuality ?? 80,
      pngCompressionLevel: data.pngCompressionLevel ?? 9,
    });
    globalSettingsLoaded = true;
  } catch {
    // Keep fallback defaults.
  }
};

const getButtonLabel = (btn: Element) => {
  const aria = btn.getAttribute('aria-label') ?? '';
  const text = btn.textContent ?? '';
  const title = btn.getAttribute('title') ?? '';

  return `${aria} ${text} ${title}`.toLowerCase();
};

const isActionButtonLabel = (btn: Element, keywords: string[]) => {
  const label = getButtonLabel(btn);
  return keywords.some((keyword) => label.includes(keyword));
};

const isUploadPendingModal = (root: Element) => {
  const text = root.textContent?.toLowerCase() ?? '';

  if (text.includes('ready to upload') || text.includes('manage the assets before adding')) {
    return true;
  }

  const hasImageAsset = /\.(jpe?g|png|webp|gif|bmp|tiff?|heic|heif)/i.test(text);
  const hasEditButton = [...root.querySelectorAll('button')].some((btn) =>
    isActionButtonLabel(btn, ['edit'])
  );

  return hasImageAsset && hasEditButton;
};

const isLegacyAddAssetsDialog = (element: Element | null) => {
  if (!element) return false;
  const dialog = element.closest('[role="dialog"], [aria-modal="true"]');
  if (!dialog) return false;
  const text = dialog.textContent?.toLowerCase() ?? '';
  return (
    text.includes('add new assets') ||
    text.includes('ready to upload') ||
    text.includes('manage the assets before adding')
  );
};

const isLikelyImageCard = (card: Element) => {
  const text = card.textContent?.toLowerCase() ?? '';
  return (
    /\.(jpe?g|png|webp|gif|bmp|tiff?|heic|heif)/.test(text) ||
    /\b(jpe?g|png|webp|gif|bmp|tiff?|heic|heif)\b/.test(text) ||
    text.includes('image')
  );
};

const isOptimizerMutationNode = (node: Node): boolean => {
  if (!(node instanceof Element)) {
    return false;
  }

  return Boolean(
    node.id === 'media-optimizer-upload-bridge' ||
    node.closest(
      '#media-optimizer-upload-bridge, [data-optimizer-action-host], [data-optimizer-footer-host], [data-optimizer-staged-modal]'
    )
  );
};

const shouldSyncForMutations = (mutations: MutationRecord[]) => {
  return mutations.some((mutation) => {
    if (isOptimizerMutationNode(mutation.target)) {
      return false;
    }

    if (mutation.type === 'attributes' && isOptimizerMutationNode(mutation.target)) {
      return false;
    }

    for (const node of mutation.addedNodes) {
      if (!isOptimizerMutationNode(node)) {
        return true;
      }
    }

    for (const node of mutation.removedNodes) {
      if (!isOptimizerMutationNode(node)) {
        return true;
      }
    }

    return mutation.type === 'characterData';
  });
};

const extractAssetName = (card: Element) => {
  const titleEl = card.querySelector('h2, [class*="CardTitle"]');
  const titleText = titleEl?.textContent?.trim() ?? '';

  if (titleText && /\.(jpe?g|png|webp|gif|bmp|tiff?|heic|heif)/i.test(titleText)) {
    return titleText.match(/[\w.-]+\.(jpe?g|png|webp|gif|bmp|tiff?|heic|heif)/i)?.[0] ?? titleText;
  }

  const cardText = card.textContent ?? '';
  const dottedMatch = cardText.match(/[\w.-]+\.(jpe?g|png|webp|gif|bmp|tiff?|heic|heif)/i);
  if (dottedMatch) {
    return dottedMatch[0];
  }

  const subtitleEl = card.querySelector('[class*="CardSubtitle"]');
  const subtitleText = subtitleEl?.textContent?.trim() ?? '';
  const extOnly = subtitleText.match(/^([a-z0-9]+)/i)?.[1]?.toLowerCase();

  if (titleText && extOnly) {
    const extMap: Record<string, string> = {
      jpg: 'jpg',
      jpeg: 'jpg',
      png: 'png',
      webp: 'webp',
      gif: 'gif',
      bmp: 'bmp',
      tif: 'tif',
      tiff: 'tiff',
      heic: 'heic',
      heif: 'heif',
    };
    const normalizedExt = extMap[extOnly] ?? extOnly;

    if (titleText.toLowerCase().endsWith(`.${normalizedExt}`)) {
      return titleText;
    }

    return `${titleText}.${normalizedExt}`;
  }

  return titleText || null;
};

const extractAssetDimensions = (card: Element) => {
  const img = card.querySelector('img');

  if (img instanceof HTMLImageElement && img.naturalWidth > 0 && img.naturalHeight > 0) {
    return { width: img.naturalWidth, height: img.naturalHeight };
  }

  const cardText = card.textContent ?? '';
  const match = cardText.match(/(\d+)\s*[×✕xX]\s*(\d+)/);

  if (match) {
    return { width: Number(match[1]), height: Number(match[2]) };
  }

  return undefined;
};

const findCardRoot = (editButton: Element, dialog: Element) => {
  let element = editButton.parentElement;

  while (element && element !== dialog) {
    if (element.getAttribute('role') === 'button') {
      return element;
    }

    if (element.tagName === 'ARTICLE' || element.querySelector('h2, [class*="CardTitle"]')) {
      return element;
    }

    element = element.parentElement;
  }

  return null;
};

const findUploadDialog = () => {
  const candidates = [
    ...document.querySelectorAll('[role="dialog"]'),
    ...document.querySelectorAll('[aria-modal="true"]'),
  ];

  return (
    candidates.find(
      (el) => !el.hasAttribute('data-optimizer-staged-modal') && isUploadPendingModal(el)
    ) ?? null
  );
};

const cleanupEnhancerDom = () => {
  document.querySelectorAll('[data-optimizer-footer-host]').forEach((el) => el.remove());
  document.querySelectorAll('[data-optimizer-action-host]').forEach((el) => el.remove());
};

const unmountBridge = () => {
  bridgeRoot?.unmount();
  bridgeRoot = null;
  bridgeHost?.remove();
  bridgeHost = null;
  mountedContainer = null;
  cleanupEnhancerDom();
  setUploadDialogElement(null);
  setUploadAssetCards([]);
};

const ensureBridgeMountedOn = (container: Element, isDialog: boolean) => {
  if (mountedContainer === container && bridgeRoot) {
    return;
  }

  if (getEditingAssetId() || getStagedUploadFiles().length > 0) {
    return;
  }

  unmountBridge();
  mountedContainer = container;

  if (isDialog) {
    const dialogElement = container as HTMLElement;
    if (getComputedStyle(dialogElement).position === 'static') {
      dialogElement.style.position = 'relative';
    }
    setUploadDialogElement(dialogElement);
  } else {
    setUploadDialogElement(null);
  }

  bridgeHost = document.createElement('div');
  bridgeHost.id = 'media-optimizer-upload-bridge';
  bridgeHost.style.cssText = 'display:none;';
  container.appendChild(bridgeHost);

  bridgeRoot = createRoot(bridgeHost);
  bridgeRoot.render(React.createElement(UploadEnhancerRoot));
};

const ensureActionHost = (actionsContainer: HTMLElement, editButton: Element, assetId: string) => {
  const selector = `[data-optimizer-action-host="${assetId}"]`;
  let actionHost = actionsContainer.querySelector(selector) as HTMLElement | null;

  if (!actionHost) {
    actionHost = document.createElement('span');
    actionHost.dataset.optimizerActionHost = assetId;
    actionHost.style.cssText = 'display:inline-flex;align-items:center;vertical-align:middle;';
    editButton.insertAdjacentElement('afterend', actionHost);
  }

  return actionHost;
};

const ensureFooterHost = (cardElement: HTMLElement, assetId: string) => {
  const parent = cardElement.parentElement;

  if (!parent) {
    return null;
  }

  const selector = `[data-optimizer-footer-host="${assetId}"]`;
  let footerHost = parent.querySelector(selector) as HTMLElement | null;

  if (!footerHost) {
    footerHost = document.createElement('div');
    footerHost.dataset.optimizerFooterHost = assetId;
    parent.appendChild(footerHost);
  }

  return footerHost;
};

const collectCards = (dialog: Element): UploadAssetEntry[] => {
  const entries: UploadAssetEntry[] = [];
  const seenCards = new Set<Element>();

  dialog.querySelectorAll('button').forEach((button) => {
    if (isActionButtonLabel(button, ['optimization'])) {
      return;
    }

    if (!isActionButtonLabel(button, ['edit'])) {
      return;
    }

    const card = findCardRoot(button, dialog);
    if (!card || seenCards.has(card)) {
      return;
    }

    seenCards.add(card);

    if (!isLikelyImageCard(card)) {
      return;
    }

    const actionsContainer = button.parentElement as HTMLElement | null;
    if (!actionsContainer) {
      return;
    }

    const assetName = extractAssetName(card);
    if (!assetName) {
      return;
    }

    let assetId = card.getAttribute('data-optimizer-asset-id');
    if (!assetId) {
      assetId = crypto.randomUUID();
      card.setAttribute('data-optimizer-asset-id', assetId);
    }

    const dimensions = extractAssetDimensions(card);

    registerAsset(assetId, assetName, dimensions);

    entries.push({
      assetId,
      assetName,
      width: dimensions?.width,
      height: dimensions?.height,
      actionsContainer: ensureActionHost(actionsContainer, button, assetId),
      footerHost: ensureFooterHost(card as HTMLElement, assetId) ?? undefined,
    });
  });

  return entries;
};

const syncUploadModal = () => {
  const dialog = findUploadDialog();

  if (!dialog) {
    if (getEditingAssetId() || getStagedUploadFiles().length > 0) {
      return;
    }

    clearUploadSession();
    cleanupEnhancerDom();
    setUploadAssetCards([]);
    if (document.body) {
      ensureBridgeMountedOn(document.body, false);
    }
    return;
  }

  ensureBridgeMountedOn(dialog, true);
  setUploadAssetCards(collectCards(dialog));
};

let syncScheduled = false;

const scheduleSyncUploadModal = () => {
  if (syncScheduled) {
    return;
  }

  syncScheduled = true;
  requestAnimationFrame(() => {
    syncScheduled = false;
    syncUploadModal();
  });
};

const isInsideMediaLibraryOrInput = (target: Element | null) => {
  if (!target) return false;
  if (window.location.pathname.includes('/plugins/upload')) return true;
  if (target.closest('[data-testid="assets-dropzone"], [data-testid="editor-file-drop-zone"]')) {
    return true;
  }
  return Boolean(
    target.closest('[role="dialog"]') ||
    document.querySelector('[data-testid="assets-dropzone"], [data-testid="editor-file-drop-zone"]')
  );
};

const GLOBAL_SETTINGS_WAIT_MS = 1500;

const waitForGlobalSettings = (): Promise<void> => {
  if (globalSettingsLoaded) {
    return Promise.resolve();
  }
  return Promise.race([
    loadGlobalSettings(),
    new Promise<void>((resolve) => {
      window.setTimeout(resolve, GLOBAL_SETTINGS_WAIT_MS);
    }),
  ]);
};

type QueuedStagedBatch = {
  files: File[];
  onConfirm: () => void;
  onCancel: () => void;
};

const pendingStagedBatches: QueuedStagedBatch[] = [];
let stagingInFlight = false;

const drainStagedBatchQueue = () => {
  if (stagingInFlight || pendingStagedBatches.length === 0) {
    return;
  }

  const next = pendingStagedBatches.shift()!;
  stagingInFlight = true;

  void waitForGlobalSettings().finally(() => {
    if (document.body) {
      ensureBridgeMountedOn(document.body, false);
    }

    const finish = () => {
      stagingInFlight = false;
      drainStagedBatchQueue();
    };

    openStagedUploadModal(
      next.files,
      () => {
        next.onConfirm();
        finish();
      },
      () => {
        next.onCancel();
        finish();
      }
    );
  });
};

const enqueueStagedBatch = (batch: QueuedStagedBatch) => {
  pendingStagedBatches.push(batch);
  drainStagedBatchQueue();
};

const attachV2UploadInterceptors = () => {
  document.addEventListener(
    'change',
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== 'file') {
        return;
      }

      const files = Array.from(target.files ?? []);
      if (files.length === 0 || isBatchApproved(files)) {
        return;
      }

      if (isLegacyAddAssetsDialog(target)) {
        return;
      }

      if (!isInsideMediaLibraryOrInput(target)) {
        return;
      }

      if (!files.some(isOptimizableImageFile)) {
        return;
      }

      event.stopImmediatePropagation();
      event.preventDefault();

      enqueueStagedBatch({
        files,
        onConfirm: () => {
          markBatchApproved(files);
          const dt = new DataTransfer();
          files.forEach((f) => dt.items.add(f));
          target.files = dt.files;
          target.dispatchEvent(new Event('change', { bubbles: true }));
        },
        onCancel: () => {
          target.value = '';
        },
      });
    },
    true
  );

  document.addEventListener(
    'drop',
    (event) => {
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0 || isBatchApproved(files)) {
        return;
      }

      const targetEl = event.target instanceof Element ? event.target : null;
      if (isLegacyAddAssetsDialog(targetEl)) {
        return;
      }

      if (!isInsideMediaLibraryOrInput(targetEl)) {
        return;
      }

      if (!files.some(isOptimizableImageFile)) {
        return;
      }

      event.stopImmediatePropagation();
      event.preventDefault();
      document.dispatchEvent(new DragEvent('dragend', { bubbles: true }));

      const dropTarget = event.target;
      enqueueStagedBatch({
        files,
        onConfirm: () => {
          markBatchApproved(files);
          const dt = new DataTransfer();
          files.forEach((f) => dt.items.add(f));
          dropTarget?.dispatchEvent(
            new DragEvent('drop', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
            })
          );
        },
        onCancel: () => {
          // Cancelled by user; drop is not replayed.
        },
      });
    },
    true
  );
};

export const initUploadEnhancer = () => {
  if (started || typeof window === 'undefined') {
    return;
  }

  started = true;
  patchUploadFetch();
  attachV2UploadInterceptors();

  const boot = () => {
    void loadGlobalSettings();
    syncUploadModal();

    const observer = new MutationObserver((mutations) => {
      if (shouldSyncForMutations(mutations)) {
        scheduleSyncUploadModal();
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
};
