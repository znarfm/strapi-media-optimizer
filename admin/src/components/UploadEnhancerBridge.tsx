import React, { useEffect, useSyncExternalStore, type MouseEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Box,
  Button,
  Field,
  Flex,
  Grid,
  IconButton,
  Modal,
  NumberInput,
  SingleSelect,
  SingleSelectOption,
  Typography,
} from '@strapi/design-system';
import { Cross, Sparkle } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { AssetOptimizationLabel } from './AssetOptimizationLabel';
import { OptimizationChoicePicker } from './OptimizationChoicePicker';
import { OptimizationCustomForm } from './OptimizationCustomForm';
import { getTranslationKey, type OptimizationChoice, type OptimizationMode } from '../pluginId';
import { getQualityFieldsForMode } from '../utils/optimizationFields';
import {
  cancelStagedUpload,
  closeAssetEditor,
  confirmStagedUpload,
  createCustomForAsset,
  createCustomFromGlobal,
  getAssetPreference,
  getDraftPreference,
  getEditingAssetId,
  getGlobalSettings,
  getStagedUploadFiles,
  getUploadAssetCards,
  getUploadDialogElement,
  getUploadStoreVersion,
  isPreferenceCustomized,
  openAssetEditor,
  saveAssetEditor,
  setAllStagedChoice,
  setAssetChoiceDirect,
  setDraftChoice,
  setDraftCustom,
  subscribeUploadAssets,
  updateAssetCustomDirect,
  updateStagedFileDimensions,
  type StagedUploadFile,
} from '../utils/uploadAssetStore';

const stopEventPropagation = (event: MouseEvent | PointerEvent) => {
  event.stopPropagation();
};

const formatFileSize = (bytes: number) => {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
};

const StagedCardControls = ({ entry }: { entry: StagedUploadFile }) => {
  useSyncExternalStore(subscribeUploadAssets, getUploadStoreVersion);
  const globalSettings = getGlobalSettings();
  const pref = getAssetPreference(entry.assetId);
  const custom = pref.custom ?? createCustomForAsset(entry.assetId);

  const qualityFields = getQualityFieldsForMode(custom.mode, entry.file.name);
  const qualityField = qualityFields[0] ?? 'webp';

  const aspectRatio =
    entry.width && entry.height && entry.height > 0 ? entry.width / entry.height : null;

  const handleWidthChange = (nextWidth: number | undefined) => {
    if (nextWidth === undefined || Number.isNaN(nextWidth) || nextWidth <= 0) {
      updateAssetCustomDirect(
        entry.assetId,
        aspectRatio ? { maxWidth: 0, maxHeight: 0 } : { maxWidth: 0 }
      );
      return;
    }
    const w = Math.max(1, nextWidth);
    if (!aspectRatio) {
      updateAssetCustomDirect(entry.assetId, { maxWidth: w });
      return;
    }
    updateAssetCustomDirect(entry.assetId, {
      maxWidth: w,
      maxHeight: Math.max(1, Math.round(w / aspectRatio)),
    });
  };

  const handleHeightChange = (nextHeight: number | undefined) => {
    if (nextHeight === undefined || Number.isNaN(nextHeight) || nextHeight <= 0) {
      updateAssetCustomDirect(
        entry.assetId,
        aspectRatio ? { maxWidth: 0, maxHeight: 0 } : { maxHeight: 0 }
      );
      return;
    }
    const h = Math.max(1, nextHeight);
    if (!aspectRatio) {
      updateAssetCustomDirect(entry.assetId, { maxHeight: h });
      return;
    }
    updateAssetCustomDirect(entry.assetId, {
      maxHeight: h,
      maxWidth: Math.max(1, Math.round(h * aspectRatio)),
    });
  };

  const globalSummary =
    globalSettings.defaultMode === 'webp'
      ? `Convert to WebP · Q${globalSettings.webpQuality}`
      : 'Compress original format';

  return (
    <Flex direction="column" alignItems="stretch" gap={2} paddingTop={1}>
      <Flex
        background="neutral100"
        padding={1}
        hasRadius
        gap={1}
        style={{ width: '100%', minWidth: 0 }}
      >
        {(['global', 'original', 'custom'] as OptimizationChoice[]).map((choice) => {
          const active = pref.choice === choice;
          const label =
            choice === 'global' ? 'Global' : choice === 'original' ? 'Original' : 'Custom';
          return (
            <Button
              key={choice}
              size="S"
              variant={active ? 'default' : 'ghost'}
              onClick={() => setAssetChoiceDirect(entry.assetId, choice)}
              style={{ flex: 1, minWidth: 0, paddingLeft: 8, paddingRight: 8 }}
            >
              {label}
            </Button>
          );
        })}
      </Flex>

      {pref.choice === 'global' && (
        <Typography variant="pi" textColor="neutral600">
          {globalSummary}
        </Typography>
      )}

      {pref.choice === 'custom' && (
        <Box padding={2} background="neutral100" hasRadius>
          <Grid.Root gap={2}>
            <Grid.Item col={7} xs={12} direction="column" alignItems="stretch">
              <Field.Root name={`mode-${entry.assetId}`}>
                <Field.Label>Format</Field.Label>
                <SingleSelect
                  size="S"
                  value={custom.mode}
                  onChange={(v: string | number) =>
                    updateAssetCustomDirect(entry.assetId, {
                      mode: v as OptimizationMode,
                    })
                  }
                >
                  <SingleSelectOption value="webp">WebP</SingleSelectOption>
                  <SingleSelectOption value="compress">Compress</SingleSelectOption>
                </SingleSelect>
              </Field.Root>
            </Grid.Item>

            <Grid.Item col={5} xs={12} direction="column" alignItems="stretch">
              <Field.Root name={`quality-${entry.assetId}`}>
                <Field.Label>{qualityField === 'png' ? 'Level' : 'Quality'}</Field.Label>
                {qualityField === 'webp' && (
                  <NumberInput
                    size="S"
                    min={1}
                    max={100}
                    value={custom.webpQuality}
                    onValueChange={(v: number | undefined) => {
                      if (v !== undefined) {
                        updateAssetCustomDirect(entry.assetId, { webpQuality: v });
                      }
                    }}
                  />
                )}
                {qualityField === 'jpeg' && (
                  <NumberInput
                    size="S"
                    min={1}
                    max={100}
                    value={custom.jpegQuality}
                    onValueChange={(v: number | undefined) => {
                      if (v !== undefined) {
                        updateAssetCustomDirect(entry.assetId, { jpegQuality: v });
                      }
                    }}
                  />
                )}
                {qualityField === 'png' && (
                  <NumberInput
                    size="S"
                    min={0}
                    max={9}
                    value={custom.pngCompressionLevel}
                    onValueChange={(v: number | undefined) => {
                      if (v !== undefined) {
                        updateAssetCustomDirect(entry.assetId, { pngCompressionLevel: v });
                      }
                    }}
                  />
                )}
              </Field.Root>
            </Grid.Item>

            <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
              <Field.Root name={`width-${entry.assetId}`}>
                <Field.Label>Width (px)</Field.Label>
                <NumberInput
                  size="S"
                  min={1}
                  value={custom.maxWidth || undefined}
                  placeholder="Auto"
                  onValueChange={handleWidthChange}
                />
              </Field.Root>
            </Grid.Item>

            <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
              <Field.Root name={`height-${entry.assetId}`}>
                <Field.Label>Height (px)</Field.Label>
                <NumberInput
                  size="S"
                  min={1}
                  value={custom.maxHeight || undefined}
                  placeholder="Auto"
                  onValueChange={handleHeightChange}
                />
              </Field.Root>
            </Grid.Item>
          </Grid.Root>
        </Box>
      )}
    </Flex>
  );
};

export const UploadEnhancerBridge = () => {
  const { formatMessage } = useIntl();
  useSyncExternalStore(subscribeUploadAssets, getUploadStoreVersion);
  const cards = useSyncExternalStore(subscribeUploadAssets, getUploadAssetCards);
  const stagedFiles = useSyncExternalStore(subscribeUploadAssets, getStagedUploadFiles);
  const editingAssetId = useSyncExternalStore(subscribeUploadAssets, getEditingAssetId);
  const draftPreference = useSyncExternalStore(subscribeUploadAssets, getDraftPreference);
  const dialogElement = useSyncExternalStore(subscribeUploadAssets, getUploadDialogElement);

  const editingCard = cards.find((card) => card.assetId === editingAssetId);
  const stagedImageCount = stagedFiles.filter((f) => f.isImage).length;

  useEffect(() => {
    if (!dialogElement || !editingAssetId) {
      return;
    }

    const previousOverflow = dialogElement.style.overflow;
    // Direct DOM mutation is intentional: we lift the host dialog's overflow while editing.
    // oxlint-disable-next-line react/immutability
    dialogElement.style.overflow = 'visible';

    return () => {
      dialogElement.style.overflow = previousOverflow;
    };
  }, [dialogElement, editingAssetId]);

  const stagedModal = (
    <Modal.Root
      open={stagedFiles.length > 0}
      onOpenChange={(open: boolean) => {
        if (!open) cancelStagedUpload();
      }}
    >
      <Modal.Content
        data-optimizer-staged-modal="true"
        style={{ maxWidth: stagedFiles.length === 1 ? '48rem' : '84rem' }}
      >
        <Modal.Header>
          <Flex justifyContent="space-between" alignItems="center" width="100%" gap={3}>
            <Flex direction="column" alignItems="flex-start" gap={0}>
              <Modal.Title>
                {formatMessage({ id: getTranslationKey('upload.modal.title') })}
              </Modal.Title>
            </Flex>

            {stagedImageCount > 1 && (
              <Flex alignItems="center" gap={1}>
                <Button size="S" variant="secondary" onClick={() => setAllStagedChoice('global')}>
                  Global
                </Button>
                <Button size="S" variant="tertiary" onClick={() => setAllStagedChoice('original')}>
                  Original
                </Button>
              </Flex>
            )}
          </Flex>
        </Modal.Header>

        <Modal.Body>
          <Grid.Root gap={4}>
            {stagedFiles.map((entry) => (
              <Grid.Item
                key={entry.assetId}
                col={stagedFiles.length === 1 ? 12 : 6}
                s={stagedFiles.length === 1 ? 12 : 6}
                xs={12}
                direction="column"
                alignItems="stretch"
              >
                <Flex
                  direction="column"
                  alignItems="stretch"
                  background="neutral0"
                  hasRadius
                  borderColor="neutral200"
                  borderWidth="1px"
                  borderStyle="solid"
                  style={{ overflow: 'hidden', height: '100%' }}
                >
                  <Box
                    background="neutral150"
                    style={{
                      height: stagedFiles.length === 1 ? 180 : 120,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      overflow: 'hidden',
                    }}
                  >
                    {entry.isImage && entry.previewUrl ? (
                      <img
                        src={entry.previewUrl}
                        alt={entry.file.name}
                        onLoad={(e) => {
                          const img = e.currentTarget;
                          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                            updateStagedFileDimensions(
                              entry.assetId,
                              img.naturalWidth,
                              img.naturalHeight
                            );
                          }
                        }}
                        style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                      />
                    ) : (
                      <Typography variant="pi" fontWeight="bold" textColor="neutral600">
                        {entry.file.name.split('.').pop()?.toUpperCase() || 'FILE'}
                      </Typography>
                    )}
                  </Box>

                  <Flex direction="column" alignItems="stretch" gap={1} padding={3} flex={1}>
                    <Typography
                      variant="omega"
                      fontWeight="semiBold"
                      textColor="neutral800"
                      ellipsis
                      title={entry.file.name}
                    >
                      {entry.file.name}
                    </Typography>
                    <Typography variant="pi" textColor="neutral500">
                      {formatFileSize(entry.file.size)}
                      {entry.width && entry.height ? ` · ${entry.width}×${entry.height}` : ''}
                    </Typography>

                    {entry.isImage && <StagedCardControls entry={entry} />}
                  </Flex>
                </Flex>
              </Grid.Item>
            ))}
          </Grid.Root>
        </Modal.Body>

        <Modal.Footer>
          <Button onClick={cancelStagedUpload} variant="tertiary">
            {formatMessage({ id: getTranslationKey('upload.modal.cancel') })}
          </Button>
          <Button onClick={confirmStagedUpload}>
            Upload {stagedFiles.length} {stagedFiles.length === 1 ? 'file' : 'files'}
          </Button>
        </Modal.Footer>
      </Modal.Content>
    </Modal.Root>
  );

  const editorPanel =
    editingAssetId && dialogElement ? (
      <Box
        position="fixed"
        top={0}
        left={0}
        right={0}
        bottom={0}
        style={{ zIndex: 10, pointerEvents: 'auto' }}
        onPointerDown={stopEventPropagation}
        onMouseDown={stopEventPropagation}
        onClick={stopEventPropagation}
      >
        <Box
          position="absolute"
          top={0}
          left={0}
          right={0}
          bottom={0}
          background="neutral800"
          style={{ opacity: 0.2 }}
          onClick={closeAssetEditor}
        />

        <Flex
          direction="column"
          alignItems="stretch"
          background="neutral0"
          hasRadius
          shadow="popupShadow"
          style={{
            position: 'fixed',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            width: 'min(520px, calc(100% - 32px))',
            maxHeight: 'min(90vh, 640px)',
            overflow: 'hidden',
            zIndex: 11,
          }}
        >
          <Flex
            tag="header"
            padding={4}
            paddingLeft={5}
            paddingRight={5}
            background="neutral100"
            justifyContent="space-between"
            alignItems="center"
            borderColor="neutral150"
            borderWidth="0 0 1px"
            borderStyle="solid"
          >
            <Typography variant="omega" fontWeight="bold" textColor="neutral800">
              {formatMessage({ id: getTranslationKey('upload.modal.title') })}
            </Typography>
            <IconButton
              label={formatMessage({ id: getTranslationKey('upload.modal.cancel') })}
              onClick={closeAssetEditor}
            >
              <Cross />
            </IconButton>
          </Flex>

          <Box padding={7} style={{ overflow: 'auto' }}>
            <Flex direction="column" alignItems="stretch" gap={5}>
              {editingCard?.assetName && (
                <Typography variant="pi" textColor="neutral600">
                  {editingCard.assetName}
                </Typography>
              )}
              <OptimizationChoicePicker value={draftPreference.choice} onChange={setDraftChoice} />
              {draftPreference.choice === 'custom' && (
                <Box background="neutral100" padding={5} hasRadius>
                  <OptimizationCustomForm
                    value={
                      draftPreference.custom ??
                      (editingAssetId
                        ? createCustomForAsset(editingAssetId)
                        : createCustomFromGlobal())
                    }
                    onChange={setDraftCustom}
                    assetName={editingCard?.assetName}
                    sourceWidth={editingCard?.width}
                    sourceHeight={editingCard?.height}
                  />
                </Box>
              )}
            </Flex>
          </Box>

          <Flex
            tag="footer"
            gap={2}
            justifyContent="flex-end"
            padding={4}
            paddingLeft={5}
            paddingRight={5}
            background="neutral100"
            borderColor="neutral150"
            borderWidth="1px 0 0"
            borderStyle="solid"
          >
            <Button onClick={closeAssetEditor} variant="tertiary">
              {formatMessage({ id: getTranslationKey('upload.modal.cancel') })}
            </Button>
            <Button onClick={saveAssetEditor}>
              {formatMessage({ id: getTranslationKey('upload.modal.save') })}
            </Button>
          </Flex>
        </Flex>
      </Box>
    ) : null;

  return (
    <>
      {cards.map((card) => (
        <React.Fragment key={card.assetId}>
          {createPortal(
            <IconButton
              label={formatMessage({ id: getTranslationKey('upload.button.label') })}
              onClick={(event: MouseEvent<HTMLButtonElement>) => {
                event.preventDefault();
                event.stopPropagation();
                openAssetEditor(card.assetId);
              }}
              variant={isPreferenceCustomized(card.assetId) ? 'default' : 'ghost'}
            >
              <Sparkle />
            </IconButton>,
            card.actionsContainer
          )}

          {card.footerHost
            ? createPortal(
                <AssetOptimizationLabel preference={getAssetPreference(card.assetId)} />,
                card.footerHost
              )
            : null}
        </React.Fragment>
      ))}

      {stagedModal}
      {editorPanel && dialogElement ? createPortal(editorPanel, dialogElement) : null}
    </>
  );
};
