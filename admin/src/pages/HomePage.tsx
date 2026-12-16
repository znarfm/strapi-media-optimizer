import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Alert,
  Badge,
  Box,
  Button,
  Checkbox,
  Divider,
  Field,
  Flex,
  Grid,
  NumberInput,
  ProgressBar,
  SingleSelect,
  SingleSelectOption,
  Tabs,
  Typography,
} from '@strapi/design-system';
import { Layouts, useNotification } from '@strapi/strapi/admin';
import type { OptimizationChoice, OptimizationMode } from '../pluginId';
import { setGlobalSettings } from '../utils/uploadAssetStore';
import {
  getSettings,
  putSettings,
  postMigrationPreview,
  postMigrationReplaceUrls,
  postS3CopyBatch,
  postS3DeleteBatch,
  postS3TestConnection,
  getLocalMigrationStats,
  postLocalMigrationTestConnection,
  postLocalMigrationBatch,
  getConversionStats,
  getConversionFiles,
  postConversionBatch,
  type ConversionStats,
  type ConversionFile,
  type SettingsLimits,
} from '../utils/pluginRequest';

/* ------------------------------------------------------------------ */
/*  Upload optimization tab                                            */
/* ------------------------------------------------------------------ */

const UploadOptimizationPanel = () => {
  const { toggleNotification } = useNotification();
  /** Ranges come from the server with the settings payload — never hardcoded here. */
  const [limits, setLimits] = useState<SettingsLimits>({
    minSvgSizeMb: 1,
    maxSvgSizeMb: 50,
    minWebpQuality: 1,
    maxWebpQuality: 100,
    minJpegQuality: 1,
    maxJpegQuality: 100,
    minPngCompressionLevel: 0,
    maxPngCompressionLevel: 9,
    supportedFileExtensions: [],
    supportedFileExtensionGroups: [],
    defaultFileExtensions: [],
  });
  const [defaultChoice, setDefaultChoice] = useState<OptimizationChoice>('global');
  const [defaultMode, setDefaultMode] = useState<OptimizationMode>('webp');
  const [quality, setQuality] = useState(82);
  const [jpegQuality, setJpegQuality] = useState(80);
  const [pngCompressionLevel, setPngCompressionLevel] = useState(9);
  const [pdfValidation, setPdfValidation] = useState(true);
  const [blockActiveContent, setBlockActiveContent] = useState(true);
  /** Held as a string so the field can be cleared while typing; validated on save. */
  const [maxSvgSize, setMaxSvgSize] = useState('5');
  const [typePolicy, setTypePolicy] = useState(true);
  const [allowedExtensions, setAllowedExtensions] = useState<string[]>([]);
  const [showAdvancedExtensions, setShowAdvancedExtensions] = useState(false);
  const [blockMultiExt, setBlockMultiExt] = useState(true);
  const [randomizeNames, setRandomizeNames] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { settings: s, limits: l } = await getSettings();
      setLimits(l);
      setDefaultChoice(s.defaultChoice);
      setDefaultMode(s.defaultMode ?? 'webp');
      setQuality(s.webpQuality);
      setJpegQuality(s.jpegQuality ?? 80);
      setPngCompressionLevel(s.pngCompressionLevel ?? 9);
      setPdfValidation(s.pdfValidationEnabled);
      setMaxSvgSize(String(s.maxSvgSizeMb));
      setBlockActiveContent(s.blockPdfActiveContent);
      setTypePolicy(s.fileTypePolicyEnabled);
      setAllowedExtensions(s.allowedFileExtensions ?? []);
      setBlockMultiExt(s.blockMultipleExtensions);
      setRandomizeNames(s.randomizeStoredFilenames);
    } catch (e) {
      toggleNotification({
        type: 'danger',
        message: e instanceof Error ? e.message : 'Failed to load settings',
      });
    } finally {
      setLoading(false);
    }
  }, [toggleNotification]);

  const toggleExtension = (ext: string, on: boolean) => {
    setAllowedExtensions((prev) => {
      const next = new Set(prev);
      if (on) next.add(ext);
      else next.delete(ext);
      return [...next].sort();
    });
  };

  const toggleGroup = (extensions: string[], on: boolean) => {
    setAllowedExtensions((prev) => {
      const next = new Set(prev);
      for (const ext of extensions) {
        if (on) next.add(ext);
        else next.delete(ext);
      }
      return [...next].sort();
    });
  };

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void load();
  }, [load]);

  const save = async () => {
    const parsedSvgSize = Number(maxSvgSize);
    if (
      !Number.isFinite(parsedSvgSize) ||
      parsedSvgSize < limits.minSvgSizeMb ||
      parsedSvgSize > limits.maxSvgSizeMb
    ) {
      toggleNotification({
        type: 'danger',
        message: `Maximum SVG size must be between ${limits.minSvgSizeMb} and ${limits.maxSvgSizeMb} MB.`,
      });
      return;
    }
    if (typePolicy && allowedExtensions.length === 0) {
      toggleNotification({
        type: 'danger',
        message: 'Select at least one allowed file type, or turn the allow-list off.',
      });
      return;
    }
    setSaving(true);
    try {
      const saved = await putSettings({
        defaultChoice,
        defaultMode,
        webpQuality: quality,
        jpegQuality,
        pngCompressionLevel,
        webpConversionEnabled: defaultChoice !== 'original',
        pdfValidationEnabled: pdfValidation,
        maxSvgSizeMb: parsedSvgSize,
        blockPdfActiveContent: blockActiveContent,
        fileTypePolicyEnabled: typePolicy,
        allowedFileExtensions: allowedExtensions,
        blockMultipleExtensions: blockMultiExt,
        randomizeStoredFilenames: randomizeNames,
      });
      setGlobalSettings({
        defaultChoice: saved.defaultChoice,
        defaultMode: saved.defaultMode,
        webpQuality: saved.webpQuality,
        jpegQuality: saved.jpegQuality,
        pngCompressionLevel: saved.pngCompressionLevel,
      });
      setMaxSvgSize(String(saved.maxSvgSizeMb));
      setAllowedExtensions(saved.allowedFileExtensions ?? []);
      toggleNotification({
        type: 'success',
        message: 'Settings saved.',
      });
    } catch (e) {
      toggleNotification({
        type: 'danger',
        message: e instanceof Error ? e.message : 'Save failed',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box background="neutral0" padding={6} hasRadius shadow="filterShadow">
      <Flex direction="column" alignItems="stretch" gap={6}>
        <Flex justifyContent="space-between" alignItems="center" wrap="wrap" gap={2}>
          <Typography variant="delta" tag="h2">
            Upload optimization
          </Typography>
        </Flex>

        <Divider />

        <Grid.Root gap={4}>
          <Grid.Item col={6} s={12} xs={12} direction="column" alignItems="stretch">
            <Field.Root name="defaultChoice">
              <Field.Label>Default upload choice</Field.Label>
              <SingleSelect
                value={defaultChoice}
                onChange={(v: string | number) => setDefaultChoice(v as OptimizationChoice)}
                disabled={loading || saving}
              >
                <SingleSelectOption value="global">Apply global settings</SingleSelectOption>
                <SingleSelectOption value="original">Keep original</SingleSelectOption>
                <SingleSelectOption value="custom">Custom defaults</SingleSelectOption>
              </SingleSelect>
            </Field.Root>
          </Grid.Item>

          <Grid.Item col={6} s={12} xs={12} direction="column" alignItems="stretch">
            <Field.Root name="defaultMode">
              <Field.Label>Global optimization format</Field.Label>
              <SingleSelect
                value={defaultMode}
                onChange={(v: string | number) => setDefaultMode(v as OptimizationMode)}
                disabled={loading || saving}
              >
                <SingleSelectOption value="webp">Convert to WebP</SingleSelectOption>
                <SingleSelectOption value="compress">Compress (keep format)</SingleSelectOption>
              </SingleSelect>
            </Field.Root>
          </Grid.Item>
        </Grid.Root>

        <Grid.Root gap={4}>
          <Grid.Item col={4} s={6} xs={12} direction="column" alignItems="stretch">
            <Field.Root name="webpQuality">
              <Field.Label>WebP quality</Field.Label>
              <NumberInput
                value={quality}
                min={limits.minWebpQuality}
                max={limits.maxWebpQuality}
                step={1}
                disabled={loading || saving}
                onValueChange={(v: number | undefined) => {
                  if (v !== undefined) setQuality(v);
                }}
              />
            </Field.Root>
          </Grid.Item>

          <Grid.Item col={4} s={6} xs={12} direction="column" alignItems="stretch">
            <Field.Root name="jpegQuality">
              <Field.Label>JPEG quality</Field.Label>
              <NumberInput
                value={jpegQuality}
                min={limits.minJpegQuality}
                max={limits.maxJpegQuality}
                step={1}
                disabled={loading || saving}
                onValueChange={(v: number | undefined) => {
                  if (v !== undefined) setJpegQuality(v);
                }}
              />
            </Field.Root>
          </Grid.Item>

          <Grid.Item col={4} s={6} xs={12} direction="column" alignItems="stretch">
            <Field.Root name="pngCompressionLevel">
              <Field.Label>PNG compression</Field.Label>
              <NumberInput
                value={pngCompressionLevel}
                min={limits.minPngCompressionLevel}
                max={limits.maxPngCompressionLevel}
                step={1}
                disabled={loading || saving}
                onValueChange={(v: number | undefined) => {
                  if (v !== undefined) setPngCompressionLevel(v);
                }}
              />
            </Field.Root>
          </Grid.Item>
        </Grid.Root>

        <Divider />

        <Typography variant="delta" tag="h2">
          Upload security
        </Typography>

        <Flex direction="column" alignItems="stretch" gap={3}>
          <Checkbox
            checked={pdfValidation}
            onCheckedChange={(v: boolean | 'indeterminate') => setPdfValidation(v === true)}
            disabled={loading || saving}
          >
            Validate PDF magic bytes
          </Checkbox>

          <Checkbox
            checked={blockActiveContent}
            onCheckedChange={(v: boolean | 'indeterminate') => setBlockActiveContent(v === true)}
            disabled={loading || saving || !pdfValidation}
          >
            Reject PDFs with JavaScript or launch actions
          </Checkbox>

          <Box style={{ maxWidth: 220 }}>
            <Field.Root name="maxSvgSizeMb">
              <Field.Label>Max SVG size (MB)</Field.Label>
              <Field.Input
                type="number"
                min={limits.minSvgSizeMb}
                max={limits.maxSvgSizeMb}
                step={1}
                value={maxSvgSize}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setMaxSvgSize(e.target.value)}
                disabled={loading || saving}
              />
            </Field.Root>
          </Box>
        </Flex>

        <Divider />

        <Box>
          <Flex justifyContent="space-between" alignItems="center" wrap="wrap" gap={2}>
            <Checkbox
              checked={typePolicy}
              onCheckedChange={(v: boolean | 'indeterminate') => setTypePolicy(v === true)}
              disabled={loading || saving}
            >
              <Typography variant="omega" fontWeight="bold">
                Allowed file types ({allowedExtensions.length})
              </Typography>
            </Checkbox>

            <Flex gap={2}>
              <Button
                variant="tertiary"
                size="S"
                onClick={() => setShowAdvancedExtensions((v) => !v)}
                disabled={loading || saving || !typePolicy}
              >
                {showAdvancedExtensions ? 'Hide extensions' : 'Edit extensions'}
              </Button>
              <Button
                variant="tertiary"
                size="S"
                onClick={() => setAllowedExtensions([...limits.defaultFileExtensions].sort())}
                disabled={
                  loading || saving || !typePolicy || limits.defaultFileExtensions.length === 0
                }
              >
                Reset
              </Button>
            </Flex>
          </Flex>

          <Box paddingTop={3}>
            <Grid.Root gap={4}>
              {limits.supportedFileExtensionGroups.map((group) => {
                const selectedCount = group.extensions.filter((e) =>
                  allowedExtensions.includes(e)
                ).length;
                const allOn =
                  selectedCount === group.extensions.length && group.extensions.length > 0;
                return (
                  <Grid.Item
                    key={group.group}
                    col={3}
                    m={6}
                    s={6}
                    xs={12}
                    direction="column"
                    alignItems="stretch"
                  >
                    <Box>
                      <Checkbox
                        checked={allOn}
                        onCheckedChange={(v: boolean | 'indeterminate') =>
                          toggleGroup(group.extensions, v === true)
                        }
                        disabled={loading || saving || !typePolicy}
                      >
                        <Typography variant="omega" fontWeight="bold">
                          {group.label} ({selectedCount}/{group.extensions.length})
                        </Typography>
                      </Checkbox>
                      {showAdvancedExtensions && (
                        <Box paddingTop={2} paddingLeft={5}>
                          <Flex wrap="wrap" gap={3}>
                            {group.extensions.map((ext) => (
                              <Box key={ext} style={{ minWidth: 72 }}>
                                <Checkbox
                                  checked={allowedExtensions.includes(ext)}
                                  onCheckedChange={(v: boolean | 'indeterminate') =>
                                    toggleExtension(ext, v === true)
                                  }
                                  disabled={loading || saving || !typePolicy}
                                >
                                  .{ext}
                                </Checkbox>
                              </Box>
                            ))}
                          </Flex>
                        </Box>
                      )}
                    </Box>
                  </Grid.Item>
                );
              })}
            </Grid.Root>
          </Box>

          <Box paddingTop={3}>
            <Checkbox
              checked={blockMultiExt}
              onCheckedChange={(v: boolean | 'indeterminate') => setBlockMultiExt(v === true)}
              disabled={loading || saving || !typePolicy}
            >
              Reject double extensions (e.g. file.php.jpg)
            </Checkbox>
          </Box>
        </Box>

        <Box>
          <Checkbox
            checked={randomizeNames}
            onCheckedChange={(v: boolean | 'indeterminate') => setRandomizeNames(v === true)}
            disabled={loading || saving}
          >
            Rename uploaded files to random names
          </Checkbox>
        </Box>

        <Flex gap={2}>
          <Button onClick={() => void save()} loading={saving} disabled={loading}>
            Save settings
          </Button>
          <Button variant="secondary" onClick={() => void load()} disabled={loading || saving}>
            Reload
          </Button>
        </Flex>
      </Flex>
    </Box>
  );
};

/* ------------------------------------------------------------------ */
/*  Migration tab                                                       */
/* ------------------------------------------------------------------ */

const gridRow: React.CSSProperties = {
  display: 'grid',
  gap: 16,
  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
  width: '100%',
};

/** Red asterisk for required labels (design system has no built-in required marker on Field). */
const RequiredMark = () => (
  <Typography
    tag="span"
    variant="pi"
    textColor="danger600"
    fontWeight="bold"
    style={{ marginLeft: '0.125rem' }}
  >
    *
  </Typography>
);

/** Alert title already says "Connection OK"; strip any duplicate prefix from the API message (incl. older servers). */
function s3ConnectionSuccessDetail(message: string): string | null {
  const stripped = message.replace(/^\s*Connection OK:?\s*/i, '').trim();
  return stripped.length > 0 ? stripped : null;
}

/**
 * RFC 4180: fields that may contain `,` or `"` are enclosed in double quotes; `"` inside a field is
 * escaped as `""`. Leading formula characters are prefixed with an apostrophe so a spreadsheet
 * does not evaluate attacker-controlled S3 object keys as formulas.
 */
function csvEscapeField(value: string): string {
  const neutralized = /^[=+\-@\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

/** Match server `migration.ts` — safe join so `backup` + `upload/x` → `backup/upload/x`, not `backupupload/x`. */
function trimS3KeyPart(p: string): string {
  return p.trim().replace(/^\/+/, '');
}
function relativeKeyFromSource(objectKey: string, sourcePrefix: string): string {
  const key = trimS3KeyPart(objectKey);
  const raw = trimS3KeyPart(sourcePrefix);
  if (!raw) return key;
  if (key === raw) return '';
  const withSlash = raw.endsWith('/') ? raw : `${raw}/`;
  if (key.startsWith(withSlash)) return key.slice(withSlash.length);
  return key;
}
function joinDestObjectKey(destPrefix: string, relativeKey: string): string {
  const dp = destPrefix.trim().replace(/^\/+|\/+$/g, '');
  const rk = trimS3KeyPart(relativeKey);
  if (!dp) return rk;
  if (!rk) return `${dp}/`;
  return `${dp}/${rk}`;
}

/** HH:MM:SS timestamp for copy/delete log lines. */
function nowTimestamp(): string {
  return new Date().toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
function logLine(msg: string): string {
  return `[${nowTimestamp()}] ${msg}`;
}

/* ------------------------------------------------------------------ */
/*  Local → S3 migration card                                          */
/* ------------------------------------------------------------------ */

const LocalMigrationCard = () => {
  const [localStats, setLocalStats] = useState<{ count: number; totalSizeMB: number } | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);

  const [lmRegion, setLmRegion] = useState('');
  const [lmBucket, setLmBucket] = useState('');
  const [lmAccessKeyId, setLmAccessKeyId] = useState('');
  const [lmSecretAccessKey, setLmSecretAccessKey] = useState('');
  const [lmBaseUrl, setLmBaseUrl] = useState('');
  const [lmKeyPrefix, setLmKeyPrefix] = useState('');
  const [lmPreserveFolders, setLmPreserveFolders] = useState(false);
  const [lmDeleteLocal, setLmDeleteLocal] = useState(false);
  const [lmProvider, setLmProvider] = useState('aws-s3');

  const [lmTestBusy, setLmTestBusy] = useState(false);
  const [lmConnectionOk, setLmConnectionOk] = useState(false);
  const [lmTestMessage, setLmTestMessage] = useState<string | null>(null);

  const [lmRunning, setLmRunning] = useState(false);
  const [lmDone, setLmDone] = useState(false);
  const [lmSucceeded, setLmSucceeded] = useState(0);
  const [lmFailed, setLmFailed] = useState(0);
  const [lmInitialTotal, setLmInitialTotal] = useState(0);
  const [lmLog, setLmLog] = useState<string[]>([]);
  const lmStopRef = useRef(false);

  const loadLocalStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      setLocalStats(await getLocalMigrationStats());
    } catch {
      // silent
    } finally {
      setStatsLoading(false);
    }
  }, []);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void loadLocalStats();
  }, [loadLocalStats]);

  const invalidateLmConnection = useCallback(() => {
    setLmConnectionOk(false);
    setLmTestMessage(null);
  }, []);

  useEffect(() => {
    return () => {
      lmStopRef.current = true;
    };
  }, []);

  const runLmTestConnection = async () => {
    setLmTestBusy(true);
    setLmTestMessage(null);
    try {
      const r = await postLocalMigrationTestConnection({
        region: lmRegion.trim(),
        bucket: lmBucket.trim(),
        accessKeyId: lmAccessKeyId.trim(),
        secretAccessKey: lmSecretAccessKey.trim(),
      });
      setLmConnectionOk(r.ok);
      setLmTestMessage(r.message);
      if (r.ok) {
        setLmDone(false);
        setLmSucceeded(0);
        setLmFailed(0);
        setLmLog([]);
      }
    } catch (e) {
      setLmConnectionOk(false);
      setLmTestMessage(e instanceof Error ? e.message : 'Test failed');
    } finally {
      setLmTestBusy(false);
    }
  };

  const startLmMigration = async () => {
    const total = localStats?.count ?? 0;
    if (total === 0) return;
    const deleteWarning = lmDeleteLocal
      ? ' Local files will be permanently deleted after each successful upload.'
      : '';
    if (
      !window.confirm(
        `This will upload ${total.toLocaleString()} file${total === 1 ? '' : 's'} to S3 and update database URLs.${deleteWarning} Continue?`
      )
    )
      return;

    lmStopRef.current = false;
    setLmRunning(true);
    setLmDone(false);
    setLmSucceeded(0);
    setLmFailed(0);
    setLmInitialTotal(total);
    const startedAt = Date.now();
    let totalSucceeded = 0;
    let totalFailed = 0;

    const payload = {
      offset: 0,
      batchSize: 5,
      region: lmRegion.trim(),
      bucket: lmBucket.trim(),
      accessKeyId: lmAccessKeyId.trim(),
      secretAccessKey: lmSecretAccessKey.trim(),
      baseUrl: lmBaseUrl.trim(),
      keyPrefix: lmKeyPrefix.trim(),
      preserveFolders: lmPreserveFolders,
      deleteLocal: lmDeleteLocal,
      provider: lmProvider.trim() || 'aws-s3',
    };

    try {
      while (true) {
        if (lmStopRef.current) {
          const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
          setLmLog((p) => [...p, logLine(`Stopped by user after ${elapsed}s.`)]);
          break;
        }

        const r = await postLocalMigrationBatch(payload);
        totalSucceeded += r.succeeded;
        totalFailed += r.failed;
        setLmSucceeded(totalSucceeded);
        setLmFailed(totalFailed);
        setLmLog((p) => [
          ...p,
          logLine(`Batch: ${r.succeeded} uploaded, ${r.failed} failed. ${r.remaining} remaining.`),
        ]);

        if (r.done) {
          const elapsed = Date.now() - startedAt;
          const elapsedStr =
            elapsed >= 60_000
              ? `${(elapsed / 60_000).toFixed(1)} min`
              : `${(elapsed / 1000).toFixed(1)} s`;
          setLmLog((p) => [
            ...p,
            logLine(
              `Migration complete in ${elapsedStr}. ${totalSucceeded} file${totalSucceeded === 1 ? '' : 's'} uploaded. Credentials cleared.`
            ),
          ]);
          setLmDone(true);
          setLmConnectionOk(false);
          setLmTestMessage(null);
          setLmAccessKeyId('');
          setLmSecretAccessKey('');
          void loadLocalStats();
          break;
        }

        if (r.processed > 0 && r.succeeded === 0) {
          setLmLog((p) => [
            ...p,
            logLine('Entire batch failed — stopping to prevent a loop. Check errors and retry.'),
          ]);
          break;
        }
      }
    } catch (e) {
      const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
      setLmLog((p) => [
        ...p,
        logLine(`${e instanceof Error ? e.message : 'Migration failed'} (after ${elapsed}s)`),
      ]);
    } finally {
      setLmRunning(false);
    }
  };

  const lmFormReady = Boolean(
    lmRegion.trim() &&
    lmBucket.trim() &&
    lmAccessKeyId.trim() &&
    lmSecretAccessKey.trim() &&
    lmBaseUrl.trim()
  );
  const lmProgressPct =
    lmInitialTotal > 0 ? Math.min(100, Math.round((lmSucceeded / lmInitialTotal) * 100)) : 0;

  return (
    <Box background="neutral0" padding={6} hasRadius shadow="filterShadow">
      <Flex direction="column" alignItems="stretch" gap={5}>
        <Typography variant="delta" tag="h2">
          Local → S3 migration
        </Typography>

        {!statsLoading && localStats && (
          <Typography variant="pi" textColor="neutral600">
            {localStats.count === 0
              ? 'No local files.'
              : `${localStats.count.toLocaleString()} file${localStats.count === 1 ? '' : 's'} · ${localStats.totalSizeMB.toFixed(1)} MB`}
          </Typography>
        )}

        <div style={gridRow}>
          <Field.Root name="lmRegion">
            <Field.Label>
              AWS region
              <RequiredMark />
            </Field.Label>
            <Field.Input
              value={lmRegion}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                setLmRegion(e.target.value);
                invalidateLmConnection();
              }}
              placeholder="ap-south-1"
              disabled={lmRunning}
            />
          </Field.Root>
          <Field.Root name="lmBucket">
            <Field.Label>
              S3 bucket
              <RequiredMark />
            </Field.Label>
            <Field.Input
              value={lmBucket}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                setLmBucket(e.target.value);
                invalidateLmConnection();
              }}
              placeholder="my-media-bucket"
              disabled={lmRunning}
            />
          </Field.Root>
        </div>

        <div style={gridRow}>
          <Field.Root name="lmAccessKeyId">
            <Field.Label>
              Access key ID
              <RequiredMark />
            </Field.Label>
            <Field.Input
              value={lmAccessKeyId}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                setLmAccessKeyId(e.target.value);
                invalidateLmConnection();
              }}
              placeholder="AKIAIOSFODNN7EXAMPLE"
              disabled={lmRunning}
              autoComplete="off"
            />
          </Field.Root>
          <Field.Root name="lmSecretAccessKey">
            <Field.Label>
              Secret access key
              <RequiredMark />
            </Field.Label>
            <Field.Input
              type="password"
              value={lmSecretAccessKey}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                setLmSecretAccessKey(e.target.value);
                invalidateLmConnection();
              }}
              placeholder="Your secret access key"
              disabled={lmRunning}
              autoComplete="off"
            />
          </Field.Root>
        </div>

        <Field.Root name="lmBaseUrl">
          <Field.Label>
            Base URL (how files will be served)
            <RequiredMark />
          </Field.Label>
          <Field.Input
            value={lmBaseUrl}
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              setLmBaseUrl(e.target.value);
              invalidateLmConnection();
            }}
            placeholder="https://my-bucket.s3.ap-south-1.amazonaws.com"
            disabled={lmRunning}
          />
        </Field.Root>

        <Field.Root name="lmKeyPrefix">
          <Field.Label>Key prefix (optional)</Field.Label>
          <Field.Input
            value={lmKeyPrefix}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setLmKeyPrefix(e.target.value)}
            placeholder="uploads/"
            disabled={lmRunning}
          />
        </Field.Root>

        <Field.Root name="lmProvider">
          <Field.Label>Strapi upload provider name</Field.Label>
          <Field.Input
            value={lmProvider}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setLmProvider(e.target.value)}
            placeholder="aws-s3"
            disabled={lmRunning}
          />
        </Field.Root>

        <Flex direction="column" alignItems="stretch" gap={3}>
          <Checkbox
            checked={lmPreserveFolders}
            onCheckedChange={(v: boolean | 'indeterminate') => setLmPreserveFolders(v === true)}
            disabled={lmRunning}
          >
            Preserve media library folder structure in S3 keys
          </Checkbox>
          <Checkbox
            checked={lmDeleteLocal}
            onCheckedChange={(v: boolean | 'indeterminate') => setLmDeleteLocal(v === true)}
            disabled={lmRunning}
          >
            Delete local files after successful upload
          </Checkbox>
        </Flex>

        {lmDeleteLocal && (
          <Alert
            title="Local files will be deleted"
            variant="warning"
            closeLabel="Dismiss"
            onClose={() => setLmDeleteLocal(false)}
          >
            Files are deleted after a successful upload.
          </Alert>
        )}

        {lmTestMessage && (
          <Alert
            title={lmConnectionOk ? 'Connection OK' : 'Connection failed'}
            variant={lmConnectionOk ? 'success' : 'danger'}
            closeLabel="Dismiss"
            onClose={() => setLmTestMessage(null)}
          >
            {lmTestMessage}
          </Alert>
        )}

        {(lmRunning || lmDone) && lmInitialTotal > 0 && (
          <Box>
            <Typography variant="omega" fontWeight="bold">
              {lmSucceeded.toLocaleString()} / {lmInitialTotal.toLocaleString()} uploaded (
              {lmProgressPct}%){lmFailed > 0 ? ` · ${lmFailed} failed` : ''}
            </Typography>
            <Box paddingTop={2} width="100%">
              <ProgressBar value={lmProgressPct} max={100} />
            </Box>
          </Box>
        )}

        <Flex gap={2} alignItems="center" wrap="wrap">
          <Button
            variant="secondary"
            onClick={() => void runLmTestConnection()}
            loading={lmTestBusy}
            disabled={!lmFormReady || lmRunning}
          >
            Test connection
          </Button>
          {lmRunning ? (
            <Button
              variant="danger"
              onClick={() => {
                lmStopRef.current = true;
              }}
            >
              Stop
            </Button>
          ) : (
            <Button
              onClick={() => void startLmMigration()}
              disabled={!lmConnectionOk || !lmFormReady || lmDone || (localStats?.count ?? 0) === 0}
            >
              {lmDone ? 'Migration complete' : 'Start migration'}
            </Button>
          )}
          {lmDone && (
            <Button
              variant="secondary"
              onClick={() => {
                setLmDone(false);
                setLmSucceeded(0);
                setLmFailed(0);
                setLmLog([]);
                void loadLocalStats();
              }}
            >
              New migration
            </Button>
          )}
        </Flex>

        {lmDone && (
          <Alert title="Migration complete" variant="success" closeLabel="Dismiss">
            Switch your upload provider to S3 and restart Strapi.
          </Alert>
        )}

        {lmLog.length > 0 && (
          <Box
            padding={3}
            background="neutral100"
            hasRadius
            style={{
              maxHeight: 240,
              overflowY: 'auto',
              fontFamily: 'monospace',
              fontSize: 13,
              lineHeight: 1.6,
            }}
          >
            {lmLog.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </Box>
        )}
      </Flex>
    </Box>
  );
};

const MigrationPanel = () => {
  const [oldUrl, setOldUrl] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [preview, setPreview] = useState<{ matchCount: number; samples: string[] } | null>(null);
  /** URL migration preview/replace only — kept separate so S3 "Start copy" is not blocked after a successful test. */
  const [urlBusy, setUrlBusy] = useState(false);
  const [log, setLog] = useState<string | null>(null);
  const [logVariant, setLogVariant] = useState<'success' | 'danger' | 'warning'>('warning');

  const [sourceAccessKeyId, setSourceAccessKeyId] = useState('');
  const [sourceSecretAccessKey, setSourceSecretAccessKey] = useState('');
  const [destAccessKeyId, setDestAccessKeyId] = useState('');
  const [destSecretAccessKey, setDestSecretAccessKey] = useState('');
  const [region, setRegion] = useState('');
  const [srcBucket, setSrcBucket] = useState('');
  const [srcPrefix, setSrcPrefix] = useState('');
  const [dstBucket, setDstBucket] = useState('');
  const [destRegion, setDestRegion] = useState('');
  const [dstPrefix, setDstPrefix] = useState('');
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [copyLog, setCopyLog] = useState<string[]>([]);
  const [s3ConnectionOk, setS3ConnectionOk] = useState(false);
  const [s3TestBusy, setS3TestBusy] = useState(false);
  const [s3TestMessage, setS3TestMessage] = useState<string | null>(null);
  const [s3SourceObjectCount, setS3SourceObjectCount] = useState<number | null>(null);
  const [s3SourceCountTruncated, setS3SourceCountTruncated] = useState(false);
  /** Cumulative objects copied in the current run (since last successful test). */
  const [s3CopiedSoFar, setS3CopiedSoFar] = useState(0);
  /** True while the auto-copy loop is running batches automatically. */
  const [s3CopyRunning, setS3CopyRunning] = useState(false);
  /** Ref-based stop flag — checked between batches to allow the user to stop. */
  const s3StopRef = useRef(false);
  /** Accumulated list of {sourceKey, destKey} for the downloadable CSV report. */
  const [s3CopyReport, setS3CopyReport] = useState<{ sourceKey: string; destKey: string }[]>([]);
  /** True once a full copy run finishes (done=true from server). */
  const [s3CopyComplete, setS3CopyComplete] = useState(false);

  /* ------ Delete section state ------ */
  const [delExpanded, setDelExpanded] = useState(false);
  const [delRegion, setDelRegion] = useState('');
  const [delBucket, setDelBucket] = useState('');
  const [delPrefix, setDelPrefix] = useState('');
  const [delAccessKeyId, setDelAccessKeyId] = useState('');
  const [delSecretAccessKey, setDelSecretAccessKey] = useState('');
  const [delRunning, setDelRunning] = useState(false);
  const [delLog, setDelLog] = useState<string[]>([]);
  const [delCursor, setDelCursor] = useState<string | undefined>(undefined);
  const delStopRef = useRef(false);
  const [delTotalDeleted, setDelTotalDeleted] = useState(0);
  const [delComplete, setDelComplete] = useState(false);

  const invalidateS3Connection = useCallback(() => {
    setS3ConnectionOk(false);
    setS3TestMessage(null);
    setS3SourceObjectCount(null);
    setS3SourceCountTruncated(false);
    setS3CopiedSoFar(0);
    setCursor(undefined);
    setS3CopyReport([]);
    setS3CopyComplete(false);
  }, []);

  const s3PayloadBase = useCallback(
    () => ({
      region,
      sourceBucket: srcBucket,
      sourcePrefix: srcPrefix,
      destBucket: dstBucket,
      destPrefix: dstPrefix,
      destRegion: destRegion.trim() || undefined,
      sourceAccessKeyId: sourceAccessKeyId.trim(),
      sourceSecretAccessKey: sourceSecretAccessKey.trim(),
      destAccessKeyId: destAccessKeyId.trim() || undefined,
      destSecretAccessKey: destSecretAccessKey.trim() || undefined,
    }),
    [
      region,
      srcBucket,
      srcPrefix,
      dstBucket,
      dstPrefix,
      destRegion,
      sourceAccessKeyId,
      sourceSecretAccessKey,
      destAccessKeyId,
      destSecretAccessKey,
    ]
  );

  /** After a successful full copy: clear AWS keys from the form; keep counts + report for progress readout and CSV. */
  const clearS3CredentialFieldsAfterSuccess = useCallback(() => {
    setSourceAccessKeyId('');
    setSourceSecretAccessKey('');
    setDestAccessKeyId('');
    setDestSecretAccessKey('');
    setS3ConnectionOk(false);
    setS3TestMessage(null);
    setCursor(undefined);
  }, []);

  const runPreview = async () => {
    const oldP = oldUrl.trim();
    const newP = newUrl.trim();
    if (!oldP || !newP) {
      setPreview(null);
      setLogVariant('danger');
      setLog(
        'Old URL prefix and new URL prefix are required. Fill both fields (no blank-only values).'
      );
      return;
    }
    setUrlBusy(true);
    setLog(null);
    setPreview(null);
    try {
      const r = await postMigrationPreview(oldP, newP);
      setPreview(r);
      setLog(null);
    } catch (e) {
      setPreview(null);
      setLogVariant('danger');
      setLog(e instanceof Error ? e.message : 'Preview failed');
    } finally {
      setUrlBusy(false);
    }
  };

  const runReplace = async () => {
    const oldP = oldUrl.trim();
    const newP = newUrl.trim();
    if (!oldP || !newP) {
      setLogVariant('danger');
      setLog('Old URL prefix and new URL prefix are required before applying a replace.');
      return;
    }
    if (
      !window.confirm(
        'This will rewrite URLs in the database. Make sure you have a backup. Continue?'
      )
    )
      return;
    setUrlBusy(true);
    setLog(null);
    try {
      const r = await postMigrationReplaceUrls(oldP, newP);
      setLogVariant('success');
      setLog(`Updated ${r.updated} row(s). Preview had matched ${r.previewMatchCount}.`);
    } catch (e) {
      setLogVariant('danger');
      setLog(e instanceof Error ? e.message : 'Replace failed');
    } finally {
      setUrlBusy(false);
    }
  };

  const runS3TestConnection = async () => {
    if (!s3FormReady) {
      setS3ConnectionOk(false);
      setS3TestMessage(
        'Fill every required source field and the destination bucket before testing.'
      );
      return;
    }
    setS3TestBusy(true);
    setS3TestMessage(null);
    try {
      const r = await postS3TestConnection(s3PayloadBase());
      setS3ConnectionOk(r.ok);
      setS3TestMessage(r.message);
      if (r.ok) {
        // A fresh successful test always re-enables Start copy, even after a previous completed run.
        setS3CopyComplete(false);
        setS3CopiedSoFar(0);
        setCursor(undefined);
        setS3CopyReport([]);
        if (typeof r.sourceObjectCount === 'number') {
          setS3SourceObjectCount(r.sourceObjectCount);
          setS3SourceCountTruncated(Boolean(r.sourceObjectCountTruncated));
        } else {
          setS3SourceObjectCount(null);
          setS3SourceCountTruncated(false);
        }
      } else {
        setS3CopiedSoFar(0);
        setCursor(undefined);
        setS3SourceObjectCount(null);
        setS3SourceCountTruncated(false);
      }
    } catch (e) {
      setS3ConnectionOk(false);
      setS3TestMessage(e instanceof Error ? e.message : 'Test failed');
      setS3CopiedSoFar(0);
      setCursor(undefined);
      setS3SourceObjectCount(null);
      setS3SourceCountTruncated(false);
    } finally {
      setS3TestBusy(false);
    }
  };

  const startS3Copy = async () => {
    if (!s3FormReady || !s3ConnectionOk) return;
    s3StopRef.current = false;
    setS3CopyRunning(true);
    setS3CopyComplete(false);
    const copyStartedAt = Date.now();

    let token: string | undefined = cursor;
    const payload = s3PayloadBase();

    try {
      while (true) {
        if (s3StopRef.current) {
          const elapsedSec = ((Date.now() - copyStartedAt) / 1000).toFixed(1);
          setCopyLog((p) => [
            ...p,
            logLine(
              `Stopped by user after ${elapsedSec}s. Click Resume copy to continue from where it left off.`
            ),
          ]);
          break;
        }

        const r = await postS3CopyBatch({ ...payload, continuationToken: token, maxKeys: 100 });

        // Use payload fields explicitly (same object sent to the API) — matches server key join rules.
        const sourcePrefix = payload.sourcePrefix ?? '';
        const destPrefix = payload.destPrefix ?? '';
        const batchReport = r.copiedKeys.map((key: string) => {
          const rel = relativeKeyFromSource(key, sourcePrefix);
          return { sourceKey: key, destKey: joinDestObjectKey(destPrefix, rel) };
        });
        setS3CopyReport((prev) => [...prev, ...batchReport]);

        token = r.done ? undefined : r.nextContinuationToken;
        setCursor(token);
        setS3CopiedSoFar((prev) => {
          if (r.done && s3SourceObjectCount != null) return s3SourceObjectCount;
          return prev + r.copiedKeys.length;
        });
        setCopyLog((p) => [
          ...p,
          logLine(
            `Batch: listed ${r.listed}, copied ${r.copiedKeys.length}. Done = ${String(r.done)}`
          ),
        ]);

        if (r.done) {
          setS3CopyComplete(true);
          const elapsedMs = Date.now() - copyStartedAt;
          const elapsedStr =
            elapsedMs >= 60_000
              ? `${(elapsedMs / 60_000).toFixed(1)} min`
              : `${(elapsedMs / 1000).toFixed(1)} s`;
          setCopyLog((p) => [
            ...p,
            logLine(
              `All objects copied successfully in ${elapsedStr}. Credentials cleared. Download the report below.`
            ),
          ]);
          clearS3CredentialFieldsAfterSuccess();
          break;
        }
      }
    } catch (e) {
      const elapsedSec = ((Date.now() - copyStartedAt) / 1000).toFixed(1);
      setCopyLog((p) => [
        ...p,
        logLine(`${e instanceof Error ? e.message : 'S3 copy failed'} (after ${elapsedSec}s)`),
      ]);
    } finally {
      setS3CopyRunning(false);
    }
  };

  const stopS3Copy = () => {
    s3StopRef.current = true;
  };

  useEffect(() => {
    return () => {
      s3StopRef.current = true;
      delStopRef.current = true;
    };
  }, []);

  const resetDeleteState = () => {
    setDelCursor(undefined);
    setDelTotalDeleted(0);
    setDelComplete(false);
  };

  const prefillDeleteFromDest = () => {
    resetDeleteState();
    setDelRegion(destRegion.trim() || region.trim());
    setDelBucket(dstBucket.trim());
    setDelPrefix(dstPrefix.trim());
    setDelAccessKeyId(destAccessKeyId.trim() || sourceAccessKeyId.trim());
    setDelSecretAccessKey(destSecretAccessKey.trim() || sourceSecretAccessKey.trim());
  };

  const startDelete = async () => {
    if (
      !delRegion.trim() ||
      !delBucket.trim() ||
      !delAccessKeyId.trim() ||
      !delSecretAccessKey.trim()
    ) {
      setDelLog((p) => [
        ...p,
        logLine('Region, bucket, access key ID and secret key are required.'),
      ]);
      return;
    }
    const targetDesc = delPrefix.trim() ? `"${delPrefix.trim()}"` : '(entire bucket)';
    if (
      !window.confirm(
        `This will PERMANENTLY DELETE all objects under ${targetDesc} in bucket "${delBucket.trim()}". This cannot be undone. Continue?`
      )
    )
      return;
    delStopRef.current = false;
    setDelRunning(true);
    setDelComplete(false);
    const startedAt = Date.now();
    let token = delCursor;
    let totalDeleted = delTotalDeleted;

    try {
      while (true) {
        if (delStopRef.current) {
          const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
          setDelLog((p) => [
            ...p,
            logLine(`Stopped by user after ${elapsed}s. Click Delete objects to resume.`),
          ]);
          break;
        }
        const r = await postS3DeleteBatch({
          region: delRegion.trim(),
          bucket: delBucket.trim(),
          prefix: delPrefix.trim(),
          accessKeyId: delAccessKeyId.trim(),
          secretAccessKey: delSecretAccessKey.trim(),
          continuationToken: token,
        });
        totalDeleted += r.deleted;
        setDelTotalDeleted(totalDeleted);
        token = r.done ? undefined : r.nextContinuationToken;
        setDelCursor(token);
        setDelLog((p) => [
          ...p,
          logLine(`Batch: listed ${r.listed}, deleted ${r.deleted}. Done = ${String(r.done)}`),
        ]);
        if (r.done) {
          setDelComplete(true);
          const elapsed = Date.now() - startedAt;
          const elapsedStr =
            elapsed >= 60_000
              ? `${(elapsed / 60_000).toFixed(1)} min`
              : `${(elapsed / 1000).toFixed(1)} s`;
          setDelLog((p) => [
            ...p,
            logLine(
              `Delete complete. ${totalDeleted} object${totalDeleted === 1 ? '' : 's'} deleted in ${elapsedStr}. Credentials cleared.`
            ),
          ]);
          setDelAccessKeyId('');
          setDelSecretAccessKey('');
          break;
        }
      }
    } catch (e) {
      const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
      setDelLog((p) => [
        ...p,
        logLine(`${e instanceof Error ? e.message : 'Delete failed'} (after ${elapsed}s)`),
      ]);
    } finally {
      setDelRunning(false);
    }
  };

  const stopDelete = () => {
    delStopRef.current = true;
  };

  const resetDelete = () => {
    setDelCursor(undefined);
    setDelTotalDeleted(0);
    setDelComplete(false);
    setDelLog([]);
  };

  const downloadCsvReport = () => {
    if (s3CopyReport.length === 0) return;
    const header = '#,Source Key,Destination Key,Status';
    const rows = s3CopyReport.map(
      (r, i) => `${i + 1},${csvEscapeField(r.sourceKey)},${csvEscapeField(r.destKey)},Copied`
    );
    const csv = [header, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `s3-copy-report-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  /** Source: region, bucket, prefix (may be empty for whole bucket), and both source keys are required. Destination: bucket required; destination keys optional. */
  const s3FormReady = Boolean(
    region.trim() &&
    srcBucket.trim() &&
    sourceAccessKeyId.trim() &&
    sourceSecretAccessKey.trim() &&
    dstBucket.trim()
  );
  /** Disabled only when the connection test hasn't passed or a copy is already running/complete. URL-migration busy state is intentionally excluded. */
  const copyDisabled = !s3ConnectionOk || !s3FormReady || s3TestBusy || s3CopyComplete;
  const s3FieldsLocked = urlBusy || s3TestBusy || s3CopyRunning;
  const urlFormReady = Boolean(oldUrl.trim() && newUrl.trim());
  const s3TestSuccessDetail =
    s3ConnectionOk && s3TestMessage ? s3ConnectionSuccessDetail(s3TestMessage) : null;

  const s3TotalForProgress = s3SourceObjectCount ?? 0;
  const s3CopyProgressPct =
    s3TotalForProgress > 0
      ? Math.min(100, Math.round((s3CopiedSoFar / s3TotalForProgress) * 100))
      : 0;

  return (
    <Flex direction="column" alignItems="stretch" gap={6}>
      <Tabs.Root defaultValue="local">
        <Tabs.List aria-label="Migration tools">
          <Tabs.Trigger value="local">Local to S3</Tabs.Trigger>
          <Tabs.Trigger value="url">URL Rewrite</Tabs.Trigger>
          <Tabs.Trigger value="copy">S3 Batch Copy</Tabs.Trigger>
        </Tabs.List>

        {/* --- Local to S3 tab --- */}
        <Tabs.Content value="local">
          <Box paddingTop={4}>
            <LocalMigrationCard />
          </Box>
        </Tabs.Content>

        {/* --- URL Rewrite tab --- */}
        <Tabs.Content value="url">
          <Box paddingTop={4}>
            <Box background="neutral0" padding={6} hasRadius shadow="filterShadow">
              <Flex direction="column" alignItems="stretch" gap={5}>
                <Typography variant="delta" tag="h2">
                  URL Rewrite
                </Typography>

                <div style={gridRow}>
                  <Field.Root name="oldUrlPrefix">
                    <Field.Label>
                      Old URL prefix
                      <RequiredMark />
                    </Field.Label>
                    <Field.Input
                      value={oldUrl}
                      onChange={(e: ChangeEvent<HTMLInputElement>) => {
                        setOldUrl(e.target.value);
                        setLog(null);
                        setPreview(null);
                      }}
                      placeholder="https://staging-cdn.example.com"
                      disabled={urlBusy}
                      required
                    />
                  </Field.Root>
                  <Field.Root name="newUrlPrefix">
                    <Field.Label>
                      New URL prefix
                      <RequiredMark />
                    </Field.Label>
                    <Field.Input
                      value={newUrl}
                      onChange={(e: ChangeEvent<HTMLInputElement>) => {
                        setNewUrl(e.target.value);
                        setLog(null);
                        setPreview(null);
                      }}
                      placeholder="https://prod-cdn.example.com"
                      disabled={urlBusy}
                      required
                    />
                  </Field.Root>
                </div>

                {preview !== null && (
                  <Typography variant="omega" fontWeight="bold">
                    {preview.matchCount} matching media record
                    {preview.matchCount === 1 ? '' : 's'}
                  </Typography>
                )}

                <Flex gap={2}>
                  <Button
                    variant="secondary"
                    onClick={() => void runPreview()}
                    loading={urlBusy}
                    disabled={!urlFormReady}
                  >
                    Preview matches
                  </Button>
                  <Button
                    onClick={() => void runReplace()}
                    loading={urlBusy}
                    disabled={!urlFormReady}
                  >
                    Apply URL Replace
                  </Button>
                </Flex>

                {log && (
                  <Alert
                    title="Result"
                    variant={logVariant}
                    closeLabel="Dismiss"
                    onClose={() => setLog(null)}
                  >
                    {log}
                  </Alert>
                )}
              </Flex>
            </Box>
          </Box>
        </Tabs.Content>

        {/* --- S3 Batch Copy tab --- */}
        <Tabs.Content value="copy">
          <Box paddingTop={4}>
            <Box background="neutral0" padding={6} hasRadius shadow="filterShadow">
              <Flex direction="column" alignItems="stretch" gap={5}>
                <Typography variant="delta" tag="h2">
                  S3 Batch Copy
                </Typography>

                {/* 2-column Source | Destination layout */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '16px',
                    alignItems: 'start',
                  }}
                >
                  {/* Source column */}
                  <Box>
                    <Flex direction="column" alignItems="stretch" gap={3}>
                      <Typography variant="delta" tag="h3">
                        Source
                      </Typography>
                      <Field.Root name="region">
                        <Field.Label>
                          AWS Region
                          <RequiredMark />
                        </Field.Label>
                        <Field.Input
                          value={region}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => {
                            setRegion(e.target.value);
                            invalidateS3Connection();
                          }}
                          placeholder="ap-south-1"
                          disabled={s3FieldsLocked}
                          required
                        />
                      </Field.Root>
                      <Field.Root name="srcBucket">
                        <Field.Label>
                          Source Bucket
                          <RequiredMark />
                        </Field.Label>
                        <Field.Input
                          value={srcBucket}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => {
                            setSrcBucket(e.target.value);
                            invalidateS3Connection();
                          }}
                          placeholder="my-source-bucket"
                          disabled={s3FieldsLocked}
                          required
                        />
                      </Field.Root>
                      <Field.Root name="srcPrefix">
                        <Field.Label>Key Prefix</Field.Label>
                        <Field.Input
                          value={srcPrefix}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => {
                            setSrcPrefix(e.target.value);
                            invalidateS3Connection();
                          }}
                          placeholder="uploads/"
                          disabled={s3FieldsLocked}
                        />
                      </Field.Root>
                      <Field.Root name="sourceAccessKeyId">
                        <Field.Label>
                          Access Key ID
                          <RequiredMark />
                        </Field.Label>
                        <Field.Input
                          value={sourceAccessKeyId}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => {
                            setSourceAccessKeyId(e.target.value);
                            invalidateS3Connection();
                          }}
                          placeholder="AKIAIOSFODNN7EXAMPLE"
                          disabled={s3FieldsLocked}
                          autoComplete="off"
                          required
                        />
                      </Field.Root>
                      <Field.Root name="sourceSecretAccessKey">
                        <Field.Label>
                          Secret Access Key
                          <RequiredMark />
                        </Field.Label>
                        <Field.Input
                          type="password"
                          value={sourceSecretAccessKey}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => {
                            setSourceSecretAccessKey(e.target.value);
                            invalidateS3Connection();
                          }}
                          placeholder="Your source secret access key"
                          disabled={s3FieldsLocked}
                          autoComplete="off"
                          required
                        />
                      </Field.Root>
                    </Flex>
                  </Box>

                  {/* Destination column */}
                  <Box>
                    <Flex direction="column" alignItems="stretch" gap={3}>
                      <Typography variant="delta" tag="h3">
                        Destination
                      </Typography>
                      <Field.Root name="dstBucket">
                        <Field.Label>
                          Destination Bucket
                          <RequiredMark />
                        </Field.Label>
                        <Field.Input
                          value={dstBucket}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => {
                            setDstBucket(e.target.value);
                            invalidateS3Connection();
                          }}
                          placeholder="my-dest-bucket"
                          disabled={s3FieldsLocked}
                          required
                        />
                      </Field.Root>
                      <Field.Root name="destRegion">
                        <Field.Label>AWS Region (optional)</Field.Label>
                        <Field.Input
                          value={destRegion}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => {
                            setDestRegion(e.target.value);
                            invalidateS3Connection();
                          }}
                          placeholder="eu-west-1"
                          disabled={s3FieldsLocked}
                        />
                      </Field.Root>
                      <Field.Root name="dstPrefix">
                        <Field.Label>Key Prefix (optional)</Field.Label>
                        <Field.Input
                          value={dstPrefix}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => {
                            setDstPrefix(e.target.value);
                            invalidateS3Connection();
                          }}
                          placeholder="backup/"
                          disabled={s3FieldsLocked}
                        />
                      </Field.Root>
                      <Field.Root name="destAccessKeyId">
                        <Field.Label>Access Key ID (optional)</Field.Label>
                        <Field.Input
                          value={destAccessKeyId}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => {
                            setDestAccessKeyId(e.target.value);
                            invalidateS3Connection();
                          }}
                          placeholder="AKIAIOSFODNN7EXAMPLE"
                          disabled={s3FieldsLocked}
                          autoComplete="off"
                        />
                      </Field.Root>
                      <Field.Root name="destSecretAccessKey">
                        <Field.Label>Secret Access Key (optional)</Field.Label>
                        <Field.Input
                          type="password"
                          value={destSecretAccessKey}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => {
                            setDestSecretAccessKey(e.target.value);
                            invalidateS3Connection();
                          }}
                          placeholder="Your destination secret access key"
                          disabled={s3FieldsLocked}
                          autoComplete="off"
                        />
                      </Field.Root>
                    </Flex>
                  </Box>
                </div>

                {s3TestMessage && (
                  <Alert
                    title={s3ConnectionOk ? 'Connection OK' : 'Connection check'}
                    variant={s3ConnectionOk ? 'success' : 'danger'}
                    closeLabel="Dismiss"
                    onClose={() => setS3TestMessage(null)}
                  >
                    {s3ConnectionOk ? (
                      s3TestSuccessDetail ? (
                        <Typography variant="omega" textColor="neutral600">
                          {s3TestSuccessDetail}
                        </Typography>
                      ) : null
                    ) : (
                      s3TestMessage
                    )}
                  </Alert>
                )}

                {(s3ConnectionOk || s3CopyComplete) && s3SourceObjectCount !== null && (
                  <Box>
                    <Typography variant="omega" fontWeight="bold">
                      {s3SourceObjectCount.toLocaleString()} object
                      {s3SourceObjectCount === 1 ? '' : 's'} ready to copy
                      {s3SourceCountTruncated ? ' (approximate)' : ''}
                    </Typography>
                    <Box paddingTop={2} width="100%">
                      <ProgressBar value={s3CopyProgressPct} max={100} />
                    </Box>
                    <Box paddingTop={1}>
                      <Typography variant="pi" textColor="neutral600">
                        {s3TotalForProgress === 0
                          ? 'No objects to copy.'
                          : `${s3CopiedSoFar.toLocaleString()} / ${s3TotalForProgress.toLocaleString()} copied (${s3CopyProgressPct}%)`}
                      </Typography>
                    </Box>
                  </Box>
                )}

                <Flex gap={2} alignItems="center" wrap="wrap">
                  <Button
                    variant="secondary"
                    onClick={() => void runS3TestConnection()}
                    loading={s3TestBusy}
                    disabled={!s3FormReady || urlBusy || s3CopyRunning}
                  >
                    Test Connection
                  </Button>
                  {s3CopyRunning ? (
                    <Button variant="danger" onClick={stopS3Copy}>
                      Stop
                    </Button>
                  ) : (
                    <Button onClick={() => void startS3Copy()} disabled={copyDisabled}>
                      {cursor ? 'Resume Copy' : 'Start Copy'}
                    </Button>
                  )}
                  {s3CopyComplete && (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setS3CopyComplete(false);
                        setS3CopiedSoFar(0);
                        setCursor(undefined);
                        setS3CopyReport([]);
                        setCopyLog([]);
                      }}
                    >
                      New Copy
                    </Button>
                  )}
                  {s3CopyComplete && s3CopyReport.length > 0 && (
                    <Button variant="secondary" onClick={downloadCsvReport}>
                      Download Report (CSV)
                    </Button>
                  )}
                </Flex>

                {copyLog.length > 0 && (
                  <Box
                    padding={3}
                    background="neutral100"
                    hasRadius
                    style={{
                      maxHeight: 240,
                      overflowY: 'auto',
                      fontFamily: 'monospace',
                      fontSize: 13,
                      lineHeight: 1.6,
                    }}
                  >
                    {copyLog.map((line, i) => (
                      <div key={i}>{line}</div>
                    ))}
                  </Box>
                )}
              </Flex>
            </Box>

            {/* Danger Zone accordion — scoped to S3 Batch Copy since it only affects S3 buckets */}
            <Box marginTop={5}>
              <Button variant="tertiary" size="S" onClick={() => setDelExpanded((x) => !x)}>
                {delExpanded ? 'Hide delete controls' : 'Delete objects from bucket'}
              </Button>

              {delExpanded && (
                <Box paddingTop={4}>
                  <Flex direction="column" alignItems="stretch" gap={3}>
                    <Flex gap={2} wrap="wrap">
                      <Button
                        variant="tertiary"
                        size="S"
                        onClick={prefillDeleteFromDest}
                        disabled={delRunning}
                      >
                        Pre-fill from destination fields
                      </Button>
                      {(delLog.length > 0 || delTotalDeleted > 0) && (
                        <Button
                          variant="ghost"
                          size="S"
                          onClick={resetDelete}
                          disabled={delRunning}
                        >
                          Reset log
                        </Button>
                      )}
                    </Flex>

                    <div style={gridRow}>
                      <Field.Root name="delRegion">
                        <Field.Label>
                          AWS Region
                          <RequiredMark />
                        </Field.Label>
                        <Field.Input
                          value={delRegion}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => {
                            resetDeleteState();
                            setDelRegion(e.target.value);
                          }}
                          placeholder="ap-south-1"
                          disabled={delRunning}
                          required
                        />
                      </Field.Root>
                      <Field.Root name="delBucket">
                        <Field.Label>
                          Bucket
                          <RequiredMark />
                        </Field.Label>
                        <Field.Input
                          value={delBucket}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => {
                            resetDeleteState();
                            setDelBucket(e.target.value);
                          }}
                          placeholder="my-media-bucket"
                          disabled={delRunning}
                          required
                        />
                      </Field.Root>
                    </div>

                    <Field.Root name="delPrefix">
                      <Field.Label>Key Prefix (optional)</Field.Label>
                      <Field.Input
                        value={delPrefix}
                        onChange={(e: ChangeEvent<HTMLInputElement>) => {
                          resetDeleteState();
                          setDelPrefix(e.target.value);
                        }}
                        placeholder="backup/ or migration-archive/"
                        disabled={delRunning}
                      />
                    </Field.Root>

                    <div style={gridRow}>
                      <Field.Root name="delAccessKeyId">
                        <Field.Label>
                          Access Key ID
                          <RequiredMark />
                        </Field.Label>
                        <Field.Input
                          value={delAccessKeyId}
                          onChange={(e: ChangeEvent<HTMLInputElement>) =>
                            setDelAccessKeyId(e.target.value)
                          }
                          placeholder="AKIAIOSFODNN7EXAMPLE"
                          disabled={delRunning}
                          autoComplete="off"
                          required
                        />
                      </Field.Root>
                      <Field.Root name="delSecretAccessKey">
                        <Field.Label>
                          Secret Access Key
                          <RequiredMark />
                        </Field.Label>
                        <Field.Input
                          type="password"
                          value={delSecretAccessKey}
                          onChange={(e: ChangeEvent<HTMLInputElement>) =>
                            setDelSecretAccessKey(e.target.value)
                          }
                          placeholder="Your secret access key"
                          disabled={delRunning}
                          autoComplete="off"
                          required
                        />
                      </Field.Root>
                    </div>

                    {delTotalDeleted > 0 && (
                      <Typography variant="omega" textColor="danger600">
                        {delTotalDeleted.toLocaleString()} deleted{delComplete ? ' (complete)' : ''}
                      </Typography>
                    )}

                    <Flex gap={2} alignItems="center">
                      {delRunning ? (
                        <Button variant="danger" onClick={stopDelete}>
                          Stop
                        </Button>
                      ) : (
                        <Button
                          variant="danger"
                          onClick={() => void startDelete()}
                          disabled={
                            !delRegion.trim() ||
                            !delBucket.trim() ||
                            !delAccessKeyId.trim() ||
                            !delSecretAccessKey.trim() ||
                            delComplete
                          }
                        >
                          {delCursor ? 'Resume Delete' : 'Delete Objects'}
                        </Button>
                      )}
                      {delComplete && (
                        <Button variant="secondary" onClick={resetDelete}>
                          Reset
                        </Button>
                      )}
                    </Flex>

                    {delLog.length > 0 && (
                      <Box
                        padding={3}
                        background="neutral100"
                        hasRadius
                        style={{
                          maxHeight: 200,
                          overflowY: 'auto',
                          fontFamily: 'monospace',
                          fontSize: 13,
                          lineHeight: 1.6,
                        }}
                      >
                        {delLog.map((line, i) => (
                          <div key={i}>{line}</div>
                        ))}
                      </Box>
                    )}
                  </Flex>
                </Box>
              )}
            </Box>
          </Box>
        </Tabs.Content>
      </Tabs.Root>
    </Flex>
  );
};

/* ------------------------------------------------------------------ */
/*  Convert existing images tab                                         */
/* ------------------------------------------------------------------ */

type FileConvStatus = {
  status: 'converting' | 'done' | 'error';
  error?: string;
  originalKB?: number;
  newKB?: number;
};

function formatSize(kb: number): string {
  return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.round(kb)} KB`;
}

function savingsSummary(savedKB: number, originalKB: number): string {
  if (originalKB <= 0 || savedKB <= 0) return '';
  const pct = Math.round((savedKB / originalKB) * 100);
  return `Saved ${formatSize(savedKB)} · ${pct}% smaller`;
}

const BATCH_SIZE = 10;
const LIST_PAGE_SIZE = 20;
const ID_COLLECT_PAGE_SIZE = 50;
const ID_COLLECT_LIMIT = 5000;

const ConversionPanel = () => {
  const [stats, setStats] = useState<ConversionStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);

  const [files, setFiles] = useState<ConversionFile[]>([]);
  const [filesPage, setFilesPage] = useState(1);
  const [filesPageCount, setFilesPageCount] = useState(1);
  const [filesTotal, setFilesTotal] = useState(0);
  const [filesLoading, setFilesLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [mimeFilter, setMimeFilter] = useState('');

  const [useCustomQuality, setUseCustomQuality] = useState(false);
  const [customQuality, setCustomQuality] = useState(82);
  const [settingsQuality, setSettingsQuality] = useState(82);
  const [losslessForPng, setLosslessForPng] = useState(false);

  const [fileStatuses, setFileStatuses] = useState<Map<number, FileConvStatus>>(new Map());

  const [bulkRunning, setBulkRunning] = useState(false);
  const [bulkConverted, setBulkConverted] = useState(0);
  const [bulkTotal, setBulkTotal] = useState(0);
  const [bulkDone, setBulkDone] = useState(false);
  const [bulkSavedKB, setBulkSavedKB] = useState(0);
  const [bulkOriginalKB, setBulkOriginalKB] = useState(0);
  const bulkStopRef = useRef(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [msg, setMsg] = useState<string | null>(null);
  const [msgVariant, setMsgVariant] = useState<'success' | 'danger' | 'warning'>('success');
  const [msgTitle, setMsgTitle] = useState<string | null>(null);

  const setFileStatus = (id: number, s: FileConvStatus) =>
    setFileStatuses((prev) => new Map([...prev, [id, s]]));

  const loadStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      setStats(await getConversionStats());
    } catch {
      // silent
    } finally {
      setStatsLoading(false);
    }
  }, []);

  useEffect(() => {
    return () => {
      bulkStopRef.current = true;
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, []);

  const loadFiles = useCallback(async (page: number, search?: string, mime?: string) => {
    setFilesLoading(true);
    try {
      const r = await getConversionFiles(page, LIST_PAGE_SIZE, search, mime);
      if (r.pageCount > 0 && page > r.pageCount) {
        const clamped = await getConversionFiles(r.pageCount, LIST_PAGE_SIZE, search, mime);
        setFilesPage(r.pageCount);
        setFiles(clamped.files);
        setFilesPageCount(clamped.pageCount);
        setFilesTotal(clamped.total);
        return;
      }
      setFiles(r.files);
      setFilesPageCount(r.pageCount);
      setFilesTotal(r.total);
    } catch {
      // silent
    } finally {
      setFilesLoading(false);
    }
  }, []);

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      setFilesPage(1);
      void loadFiles(1, value, mimeFilter);
    }, 400);
  };

  const handleMimeChange = (value: string) => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    setMimeFilter(value);
    setFilesPage(1);
    void loadFiles(1, searchQuery, value);
  };

  const clearFilters = () => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    setSearchQuery('');
    setMimeFilter('');
    setFilesPage(1);
    void loadFiles(1, '', '');
  };

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void loadStats();
    void loadFiles(1);
    getSettings()
      .then(({ settings }) => setSettingsQuality(settings.webpQuality))
      .catch(() => {});
  }, [loadStats, loadFiles]);

  const effectiveQuality = useCustomQuality ? customQuality : settingsQuality;

  const convertSingle = async (file: ConversionFile) => {
    setFileStatus(file.id, { status: 'converting' });
    try {
      const losslessMimes = losslessForPng ? ['image/png'] : [];
      const r = await postConversionBatch({
        fileIds: [file.id],
        quality: effectiveQuality,
        losslessMimes,
      });
      if (r.converted > 0) {
        setFileStatus(file.id, { status: 'done', originalKB: file.size, newKB: r.newKB });
        void loadStats();
      } else {
        const err = r.errors[0];
        setFileStatus(file.id, { status: 'error', error: err?.error ?? 'No result' });
      }
    } catch (e) {
      setFileStatus(file.id, { status: 'error', error: e instanceof Error ? e.message : 'Failed' });
    }
  };

  const startBulkConvert = async () => {
    const toConvert = filesTotal;
    if (toConvert === 0) {
      setMsgVariant('success');
      setMsgTitle(null);
      setMsg(
        searchQuery || mimeFilter
          ? 'No files match the current filters.'
          : 'All images are already in WebP format.'
      );
      return;
    }
    const filterDesc = [
      searchQuery && `name contains "${searchQuery}"`,
      mimeFilter && `type: ${mimeFilter}`,
    ]
      .filter(Boolean)
      .join(', ');
    if (
      !window.confirm(
        `This will convert ${toConvert.toLocaleString()} non-WebP image${toConvert === 1 ? '' : 's'}${filterDesc ? ` (${filterDesc})` : ''} to WebP and replace the original files in storage. Make sure you have a backup. Continue?`
      )
    )
      return;

    bulkStopRef.current = false;
    setBulkRunning(true);
    setBulkConverted(0);
    setBulkDone(false);
    setBulkSavedKB(0);
    setBulkOriginalKB(0);
    setBulkTotal(toConvert);
    setMsg(null);
    setMsgTitle(null);
    setFileStatuses(new Map());

    let localConverted = 0;
    let localFailed = 0;
    let localSavedKB = 0;
    let localOriginalKB = 0;

    try {
      // Collect all convertible IDs (up to ID_COLLECT_LIMIT)
      const allIds: number[] = [];
      let idPage = 1;
      while (allIds.length < ID_COLLECT_LIMIT) {
        const r = await getConversionFiles(
          idPage,
          ID_COLLECT_PAGE_SIZE,
          searchQuery || undefined,
          mimeFilter || undefined
        );
        for (const f of r.files) allIds.push(f.id);
        if (idPage >= r.pageCount || r.files.length === 0) break;
        idPage++;
      }
      setBulkTotal(allIds.length);

      const losslessMimes = losslessForPng ? ['image/png'] : [];

      // Convert in batches
      for (let i = 0; i < allIds.length; i += BATCH_SIZE) {
        if (bulkStopRef.current) break;
        const batch = allIds.slice(i, i + BATCH_SIZE);
        const r = await postConversionBatch({
          fileIds: batch,
          quality: effectiveQuality,
          losslessMimes,
        });
        localConverted += r.converted;
        localFailed += r.failed;
        localSavedKB += r.savedKB;
        localOriginalKB += r.originalKB;
        setBulkConverted(localConverted);
        setBulkSavedKB(localSavedKB);
        setBulkOriginalKB(localOriginalKB);
        for (const id of batch) {
          const err = r.errors.find((e) => e.id === id);
          setFileStatus(id, err ? { status: 'error', error: err.error } : { status: 'done' });
        }
      }

      const savings = savingsSummary(localSavedKB, localOriginalKB);
      const savingsSuffix = savings ? ` ${savings}.` : '';

      if (bulkStopRef.current) {
        setMsgVariant('warning');
        setMsgTitle('Stopped');
        const failedSuffix = localFailed > 0 ? ` ${localFailed} failed.` : '';
        setMsg(
          `Converted ${localConverted.toLocaleString()} file(s) before stopping.${failedSuffix}${savingsSuffix} Run Convert All again to resume.`
        );
      } else {
        setBulkDone(true);
        if (localConverted === 0 && localFailed > 0) {
          setMsgVariant('danger');
          setMsgTitle('Conversion failed');
          setMsg(
            `${localFailed} file${localFailed === 1 ? '' : 's'} failed to convert. Hover the X Error tag on each row to see why.`
          );
        } else if (localFailed > 0) {
          setMsgVariant('warning');
          setMsgTitle('Completed with errors');
          setMsg(
            `${localConverted.toLocaleString()} file${localConverted === 1 ? '' : 's'} converted, ${localFailed} failed. Hover the X Error tag on each row to see why.${savingsSuffix}`
          );
        } else {
          setMsgVariant('success');
          setMsgTitle('Done');
          setMsg(
            `${localConverted.toLocaleString()} file${localConverted === 1 ? '' : 's'} converted to WebP.${savingsSuffix}`
          );
        }
      }
      void loadStats();
      void loadFiles(filesPage, searchQuery, mimeFilter);
    } catch (e) {
      setMsgVariant('danger');
      setMsgTitle('Error');
      setMsg(e instanceof Error ? e.message : 'Bulk conversion failed');
    } finally {
      setBulkRunning(false);
    }
  };

  const stopBulk = () => {
    bulkStopRef.current = true;
  };

  const bulkProgressPct =
    bulkTotal > 0 ? Math.min(100, Math.round((bulkConverted / bulkTotal) * 100)) : 0;

  return (
    <Box background="neutral0" padding={6} hasRadius shadow="filterShadow">
      <Flex direction="column" alignItems="stretch" gap={5}>
        {/* Header + primary actions */}
        <Flex justifyContent="space-between" alignItems="center" wrap="wrap" gap={3}>
          <Typography variant="delta" tag="h2">
            Convert existing images
          </Typography>

          <Flex gap={2} alignItems="center" wrap="wrap">
            {bulkRunning ? (
              <Button variant="danger" onClick={stopBulk}>
                Stop
              </Button>
            ) : (
              <Button
                onClick={() => void startBulkConvert()}
                disabled={filesTotal === 0 || bulkRunning || filesLoading}
              >
                Convert All ({filesTotal.toLocaleString()})
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={() => {
                void loadStats();
                void loadFiles(filesPage, searchQuery, mimeFilter);
              }}
              disabled={bulkRunning || statsLoading}
            >
              Refresh
            </Button>
          </Flex>
        </Flex>

        {statsLoading ? (
          <Typography variant="pi" textColor="neutral500">
            Loading…
          </Typography>
        ) : stats ? (
          <Typography variant="omega" textColor="neutral700">
            Total {stats.total.toLocaleString()} · WebP {stats.alreadyWebP.toLocaleString()} · To
            convert {stats.needsConversion.toLocaleString()}
          </Typography>
        ) : null}
        <Flex gap={5} alignItems="center" wrap="wrap">
          <Checkbox
            checked={useCustomQuality}
            onCheckedChange={(v: boolean | 'indeterminate') => setUseCustomQuality(v === true)}
            disabled={bulkRunning}
          >
            Override quality ({effectiveQuality})
          </Checkbox>
          <Checkbox
            checked={losslessForPng}
            onCheckedChange={(v: boolean | 'indeterminate') => setLosslessForPng(v === true)}
            disabled={bulkRunning}
          >
            Lossless WebP for PNGs
          </Checkbox>
        </Flex>

        {useCustomQuality && (
          <Box style={{ maxWidth: 220 }}>
            <Field.Root name="bulkQuality">
              <Field.Label>Quality (1–100)</Field.Label>
              <NumberInput
                min={1}
                max={100}
                step={1}
                value={customQuality}
                disabled={bulkRunning}
                onValueChange={(v: number | undefined) => {
                  if (v !== undefined) setCustomQuality(v);
                }}
              />
            </Field.Root>
          </Box>
        )}

        {/* Progress & Alerts */}
        {(bulkRunning || bulkDone) && bulkTotal > 0 && (
          <Box>
            <Typography variant="omega" fontWeight="bold">
              {bulkConverted.toLocaleString()} / {bulkTotal.toLocaleString()} converted (
              {bulkProgressPct}%)
              {bulkSavedKB > 0 ? ` · ${savingsSummary(bulkSavedKB, bulkOriginalKB)}` : ''}
            </Typography>
            <Box paddingTop={2} width="100%">
              <ProgressBar value={bulkProgressPct} max={100} />
            </Box>
          </Box>
        )}

        {msg && (
          <Alert
            title={
              msgTitle ??
              (msgVariant === 'success' ? 'Done' : msgVariant === 'warning' ? 'Stopped' : 'Error')
            }
            variant={msgVariant}
            closeLabel="Dismiss"
            onClose={() => {
              setMsg(null);
              setMsgTitle(null);
            }}
          >
            {msg}
          </Alert>
        )}

        <Divider />

        <Flex justifyContent="space-between" alignItems="center" wrap="wrap" gap={2}>
          <Typography variant="omega" fontWeight="bold">
            {!filesLoading && filesTotal > 0
              ? `${filesTotal.toLocaleString()} file${filesTotal === 1 ? '' : 's'} · ${filesPage}/${filesPageCount}`
              : 'Files'}
          </Typography>
          <Flex gap={2}>
            <Button
              size="S"
              variant="ghost"
              disabled={filesPage <= 1 || filesLoading || bulkRunning}
              onClick={() => {
                const p = filesPage - 1;
                setFilesPage(p);
                void loadFiles(p, searchQuery, mimeFilter);
              }}
            >
              ← Prev
            </Button>
            <Button
              size="S"
              variant="ghost"
              disabled={filesPage >= filesPageCount || filesLoading || bulkRunning}
              onClick={() => {
                const p = filesPage + 1;
                setFilesPage(p);
                void loadFiles(p, searchQuery, mimeFilter);
              }}
            >
              Next →
            </Button>
          </Flex>
        </Flex>

        {/* Filter row */}
        <Flex gap={3} alignItems="flex-end" wrap="wrap">
          <Box style={{ flex: '1 1 200px', minWidth: 150 }}>
            <Field.Root name="fileSearch">
              <Field.Label>Search</Field.Label>
              <Field.Input
                value={searchQuery}
                onChange={(e: ChangeEvent<HTMLInputElement>) => handleSearchChange(e.target.value)}
                placeholder="Name…"
                disabled={bulkRunning}
              />
            </Field.Root>
          </Box>
          <Box style={{ minWidth: 150 }}>
            <Field.Root name="mimeFilter">
              <Field.Label>File type</Field.Label>
              <SingleSelect
                value={mimeFilter || 'all'}
                onChange={(v: string | number) => handleMimeChange(v === 'all' ? '' : String(v))}
                disabled={bulkRunning}
              >
                <SingleSelectOption value="all">All types</SingleSelectOption>
                <SingleSelectOption value="image/jpeg">JPEG</SingleSelectOption>
                <SingleSelectOption value="image/png">PNG</SingleSelectOption>
                <SingleSelectOption value="image/gif">GIF</SingleSelectOption>
                <SingleSelectOption value="image/bmp">BMP</SingleSelectOption>
                <SingleSelectOption value="image/tiff">TIFF</SingleSelectOption>
                <SingleSelectOption value="image/heic">HEIC</SingleSelectOption>
              </SingleSelect>
            </Field.Root>
          </Box>
          {(searchQuery || mimeFilter) && (
            <Button size="S" variant="ghost" onClick={clearFilters} disabled={bulkRunning}>
              Clear filters
            </Button>
          )}
        </Flex>

        <Divider />

        {files.length === 0 && filesLoading ? (
          <Typography variant="omega" textColor="neutral500">
            Loading…
          </Typography>
        ) : files.length === 0 ? (
          <Typography variant="omega" textColor="neutral600">
            {searchQuery || mimeFilter ? 'No matches.' : 'No non-WebP images.'}
          </Typography>
        ) : (
          <div
            style={{
              opacity: filesLoading ? 0.45 : 1,
              transition: 'opacity 0.15s ease',
              pointerEvents: filesLoading ? 'none' : 'auto',
            }}
          >
            <Flex direction="column" alignItems="stretch" gap={2}>
              {files.map((file) => {
                const fileStatus = fileStatuses.get(file.id);
                const isConverting = fileStatus?.status === 'converting';
                const isDone = fileStatus?.status === 'done';
                const isError = fileStatus?.status === 'error';
                const thumbUrl = (file.formats as any)?.thumbnail?.url ?? file.url;

                return (
                  <Box key={file.id} padding={3} background="neutral100" hasRadius>
                    <Flex alignItems="center" gap={3}>
                      {/* Thumbnail */}
                      <Box
                        background="neutral200"
                        hasRadius
                        style={{
                          width: 48,
                          height: 48,
                          overflow: 'hidden',
                          flexShrink: 0,
                        }}
                      >
                        <img
                          src={thumbUrl}
                          alt=""
                          style={{
                            width: '100%',
                            height: '100%',
                            objectFit: 'cover',
                            display: 'block',
                          }}
                          onError={(e) => {
                            (e.target as HTMLImageElement).style.display = 'none';
                          }}
                        />
                      </Box>

                      {/* File info */}
                      <Box flex={1} style={{ minWidth: 0 }}>
                        <Typography variant="omega" fontWeight="bold" ellipsis tag="p">
                          {file.name}
                        </Typography>
                        <Typography variant="pi" textColor="neutral500">
                          {file.mime} &middot; {file.size.toFixed(1)} KB
                        </Typography>
                      </Box>

                      {/* Status */}
                      {isDone && (
                        <Flex direction="column" alignItems="flex-end" gap={1}>
                          <Badge backgroundColor="success100" textColor="success600">
                            Converted
                          </Badge>
                          {fileStatus?.originalKB != null && fileStatus?.newKB != null && (
                            <Typography variant="pi" textColor="neutral500">
                              {formatSize(fileStatus.originalKB)} → {formatSize(fileStatus.newKB)}
                              {fileStatus.originalKB > 0
                                ? ` (−${Math.round(((fileStatus.originalKB - fileStatus.newKB) / fileStatus.originalKB) * 100)}%)`
                                : ''}
                            </Typography>
                          )}
                        </Flex>
                      )}
                      {isError && (
                        <Badge
                          backgroundColor="danger100"
                          textColor="danger600"
                          title={fileStatus?.error}
                        >
                          Error
                        </Badge>
                      )}

                      {/* Action button */}
                      {!isDone && (
                        <Button
                          size="S"
                          variant={isError ? 'ghost' : 'secondary'}
                          onClick={() => void convertSingle(file)}
                          disabled={isConverting || bulkRunning}
                          loading={isConverting}
                        >
                          {isError ? 'Retry' : 'Convert'}
                        </Button>
                      )}
                    </Flex>
                  </Box>
                );
              })}
            </Flex>
          </div>
        )}
      </Flex>
    </Box>
  );
};

/* ------------------------------------------------------------------ */
/*  Page shell                                                          */
/* ------------------------------------------------------------------ */

type TabKey = 'optimization' | 'migration' | 'conversion';

const HomePage = () => {
  const [tab, setTab] = useState<TabKey>('optimization');

  return (
    <Layouts.Root>
      <Layouts.Header title="Media Optimizer" />
      <Layouts.Content>
        <Tabs.Root variant="simple" value={tab} onValueChange={(v: string) => setTab(v as TabKey)}>
          <Tabs.List aria-label="Plugin sections">
            <Tabs.Trigger value="optimization">Upload optimization</Tabs.Trigger>
            <Tabs.Trigger value="conversion">Convert existing</Tabs.Trigger>
            <Tabs.Trigger value="migration">Migration</Tabs.Trigger>
          </Tabs.List>
          <Box paddingTop={6}>
            <Tabs.Content value="optimization">
              <UploadOptimizationPanel />
            </Tabs.Content>
            <Tabs.Content value="conversion">
              <ConversionPanel />
            </Tabs.Content>
            <Tabs.Content value="migration">
              <MigrationPanel />
            </Tabs.Content>
          </Box>
        </Tabs.Root>
      </Layouts.Content>
    </Layouts.Root>
  );
};

export { HomePage };
