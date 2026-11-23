import React, { useEffect, useSyncExternalStore, type MouseEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Box,
  Button,
  Flex,
  Grid,
  IconButton,
  Typography,
} from '@strapi/design-system';
import { Cross, Sparkle } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { AssetOptimizationLabel } from './AssetOptimizationLabel';
import { OptimizationChoicePicker } from './OptimizationChoicePicker';
import { OptimizationCustomForm } from './OptimizationCustomForm';
import { getTranslationKey } from '../pluginId';
import {
  cancelStagedUpload,
  closeAssetEditor,
  confirmStagedUpload,
  createCustomForAsset,
  createCustomFromGlobal,
  getAssetPreference,
  getDraftPreference,
  getEditingAssetId,
  getStagedUploadFiles,
  getUploadAssetCards,
  getUploadDialogElement,
  isPreferenceCustomized,
  openAssetEditor,
  saveAssetEditor,
  setDraftChoice,
  setDraftCustom,
  subscribeUploadAssets,
  updateStagedFileDimensions,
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

export const UploadEnhancerBridge = () => {
  const { formatMessage } = useIntl();
  const cards = useSyncExternalStore(subscribeUploadAssets, getUploadAssetCards);
  const stagedFiles = useSyncExternalStore(subscribeUploadAssets, getStagedUploadFiles);
  const editingAssetId = useSyncExternalStore(subscribeUploadAssets, getEditingAssetId);
  const draftPreference = useSyncExternalStore(subscribeUploadAssets, getDraftPreference);
  const dialogElement = useSyncExternalStore(subscribeUploadAssets, getUploadDialogElement);

  const editingCard = cards.find((card) => card.assetId === editingAssetId);
  const editingStaged = stagedFiles.find((entry) => entry.assetId === editingAssetId);
  const editingName = editingCard?.assetName ?? editingStaged?.file.name;
  const editingWidth = editingCard?.width ?? editingStaged?.width;
  const editingHeight = editingCard?.height ?? editingStaged?.height;

  useEffect(() => {
    if (!dialogElement || !editingAssetId) {
      return;
    }

    const previousOverflow = dialogElement.style.overflow;
    dialogElement.style.overflow = 'visible';

    return () => {
      dialogElement.style.overflow = previousOverflow;
    };
  }, [dialogElement, editingAssetId]);

  const stagedModal =
    stagedFiles.length > 0 && typeof document !== 'undefined' ? (
      <Box
        data-optimizer-staged-modal="true"
        position="fixed"
        top={0}
        left={0}
        right={0}
        bottom={0}
        style={{ zIndex: 1000, pointerEvents: 'auto' }}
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
          style={{ opacity: 0.45 }}
          onClick={cancelStagedUpload}
        />

        <Flex
          role="dialog"
          aria-modal="true"
          data-optimizer-staged-modal="true"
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
            width: 'min(820px, calc(100% - 32px))',
            maxHeight: 'min(90vh, 720px)',
            overflow: 'hidden',
            zIndex: 1001,
          }}
        >
          <Flex
            tag="header"
            padding={4}
            paddingLeft={6}
            paddingRight={6}
            background="neutral100"
            justifyContent="space-between"
            alignItems="center"
            borderColor="neutral150"
            borderWidth="0 0 1px"
            borderStyle="solid"
          >
            <Flex direction="column" alignItems="flex-start" gap={1}>
              <Typography variant="beta" tag="h2" textColor="neutral800">
                {formatMessage({ id: getTranslationKey('upload.modal.title') })}
              </Typography>
              <Typography variant="pi" textColor="neutral600">
                {stagedFiles.length} {stagedFiles.length === 1 ? 'asset' : 'assets'} ready to upload
              </Typography>
            </Flex>
            <IconButton
              label={formatMessage({ id: getTranslationKey('upload.modal.cancel') })}
              onClick={cancelStagedUpload}
            >
              <Cross />
            </IconButton>
          </Flex>

          <Box padding={6} style={{ overflow: 'auto', flex: 1 }}>
            <Grid.Root gap={4}>
              {stagedFiles.map((entry) => {
                const customized = isPreferenceCustomized(entry.assetId);

                return (
                  <Grid.Item key={entry.assetId} col={4} s={6} xs={12} direction="column" alignItems="stretch">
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
                        position="relative"
                        background="neutral150"
                        style={{ height: 140, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}
                      >
                        {entry.isImage && entry.previewUrl ? (
                          <img
                            src={entry.previewUrl}
                            alt={entry.file.name}
                            onLoad={(e) => {
                              const img = e.currentTarget;
                              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                                updateStagedFileDimensions(entry.assetId, img.naturalWidth, img.naturalHeight);
                              }
                            }}
                            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                          />
                        ) : (
                          <Typography variant="pi" fontWeight="bold" textColor="neutral600">
                            {entry.file.name.split('.').pop()?.toUpperCase() || 'FILE'}
                          </Typography>
                        )}

                        {entry.isImage && (
                          <Box position="absolute" top={2} right={2}>
                            <IconButton
                              label={formatMessage({ id: getTranslationKey('upload.button.label') })}
                              onClick={(event: MouseEvent<HTMLButtonElement>) => {
                                event.preventDefault();
                                event.stopPropagation();
                                openAssetEditor(entry.assetId);
                              }}
                              variant={customized ? 'default' : 'secondary'}
                            >
                              <Sparkle />
                            </IconButton>
                          </Box>
                        )}
                      </Box>

                      <Flex direction="column" alignItems="stretch" gap={1} padding={3} style={{ flex: 1 }}>
                        <Typography
                          variant="omega"
                          fontWeight="semiBold"
                          textColor="neutral800"
                          style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                          title={entry.file.name}
                        >
                          {entry.file.name}
                        </Typography>
                        <Typography variant="pi" textColor="neutral500">
                          {formatFileSize(entry.file.size)}
                          {entry.width && entry.height ? ` · ${entry.width}×${entry.height}` : ''}
                        </Typography>

                        {entry.isImage && (
                          <AssetOptimizationLabel preference={getAssetPreference(entry.assetId)} />
                        )}
                      </Flex>
                    </Flex>
                  </Grid.Item>
                );
              })}
            </Grid.Root>
          </Box>

          <Flex
            tag="footer"
            gap={2}
            justifyContent="flex-end"
            padding={4}
            paddingLeft={6}
            paddingRight={6}
            background="neutral100"
            borderColor="neutral150"
            borderWidth="1px 0 0"
            borderStyle="solid"
          >
            <Button onClick={cancelStagedUpload} variant="tertiary">
              {formatMessage({ id: getTranslationKey('upload.modal.cancel') })}
            </Button>
            <Button onClick={confirmStagedUpload}>
              Upload {stagedFiles.length} {stagedFiles.length === 1 ? 'asset' : 'assets'}
            </Button>
          </Flex>
        </Flex>
      </Box>
    ) : null;

  const editorTarget = dialogElement ?? (typeof document !== 'undefined' ? document.body : null);

  const editorPanel =
    editingAssetId && editorTarget ? (
      <Box
        data-optimizer-staged-modal="true"
        position="fixed"
        top={0}
        left={0}
        right={0}
        bottom={0}
        style={{ zIndex: 1010, pointerEvents: 'auto' }}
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
          style={{ opacity: 0.25 }}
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
            zIndex: 1011,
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
              {editingName && (
                <Typography variant="pi" textColor="neutral600">
                  {editingName}
                </Typography>
              )}
              <OptimizationChoicePicker
                value={draftPreference.choice}
                onChange={setDraftChoice}
              />
              {draftPreference.choice === 'custom' && (
                <Box background="neutral100" padding={5} hasRadius>
                  <OptimizationCustomForm
                    value={
                      draftPreference.custom ??
                      (editingAssetId ? createCustomForAsset(editingAssetId) : createCustomFromGlobal())
                    }
                    onChange={setDraftCustom}
                    assetName={editingName}
                    sourceWidth={editingWidth}
                    sourceHeight={editingHeight}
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

      {stagedModal && typeof document !== 'undefined' ? createPortal(stagedModal, document.body) : null}
      {editorPanel && editorTarget ? createPortal(editorPanel, editorTarget) : null}
    </>
  );
};
