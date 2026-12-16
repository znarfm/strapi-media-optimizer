<img src="assets/logo.svg" width="72" height="72" alt="Media Optimizer icon" />

# Media Optimizer

Strapi 5 plugin for secure uploads and automatic media optimization.

Media Optimizer blocks risky file uploads, validates images and documents by content, converts raster images to WebP (or compresses them in their original format), and provides admin tools for bulk conversion and storage migration.

Built on top of [strapi-plugin-media-webp-convertor](https://github.com/giri943/strapi-plugin-media-webp-convertor) with per-upload controls ported from [strapi-plugin-image-optimizer](https://github.com/frkntmbs/strapi-plugin-image-optimizer).

## Features

- **Upload security** — default-deny extension allow-list, magic-byte content verification, executable/polyglot blocking, filename checks, and SVG/PDF active-content scanning.
- **Automatic optimization** — converts uploaded raster images to WebP or compresses them while keeping the original format.
- **Per-upload override modal** — choose `Apply global settings`, `Keep original`, or `Custom` (format, quality/compression, aspect-ratio resize) inside the Media Library upload flow.
- **Bulk conversion** — find and convert existing non-WebP assets in place, with search, MIME filtering, progress, and savings summary.
- **Migration tools** — upload local files to S3, rewrite database URL prefixes, copy S3 objects in batches, and delete prefix-scoped S3 objects.
- **Admin settings** — configure optimization defaults, quality, upload policy, document validation, and filename handling from the Strapi admin panel.

## Requirements

- Strapi **5.x**
- Node.js **>= 26**
- `sharp` **>= 0.30** (included in a standard Strapi install)
- `pnpm` for development (version pinned in `package.json`)

## Installation

```bash
npm install strapi-media-optimizer
# or
pnpm add strapi-media-optimizer
# or
yarn add strapi-media-optimizer
```

## Quick Start

Enable the plugin in `config/plugins.ts` (or `.js`):

```ts
export default () => ({
  'media-optimizer': {
    enabled: true,
  },
});
```

Rebuild and restart Strapi:

```bash
npm run build
npm run develop
```

Open **Media Optimizer** in the admin sidebar (`/admin/plugins/media-optimizer`), then configure permissions under **Settings → Roles → Media Optimizer**.

> [!NOTE]
> Settings saved from the admin panel are stored in Strapi's plugin store and take precedence over values in `config/plugins.ts`. Config values act as initial defaults until overwritten in the UI.

## Configuration

### Minimal setup (admin GUI)

Enable the plugin as shown above, then configure optimization defaults, quality, allowed file types, and document validation in the admin panel.

### Full config example

```ts
export default ({ env }) => ({
  'media-optimizer': {
    enabled: true,
    config: {
      // Upload optimization
      defaultChoice: 'global', // 'global' | 'original' | 'custom'
      defaultMode: 'webp', // 'webp' | 'compress'
      webpQuality: 82, // 1–100
      jpegQuality: 80, // 1–100 (used in 'compress' mode)
      pngCompressionLevel: 9, // 0–9 (used in 'compress' mode)
      webpConversionEnabled: true, // false disables default optimization; validation still runs

      // Upload security
      fileTypePolicyEnabled: true,
      allowedFileExtensions: [], // [] = recommended set; non-empty replaces it
      blockMultipleExtensions: true, // reject e.g. shell.php.jpg
      randomizeStoredFilenames: false,

      // Document validation
      pdfValidationEnabled: true,
      blockPdfActiveContent: true, // reject PDFs with /JavaScript or /Launch
      maxSvgSizeMb: 5, // 1–50 MB
    },
  },
});
```

### Options

| Key                        | Type                                 | Default    | Description                                                                                                                      |
| -------------------------- | ------------------------------------ | ---------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `defaultChoice`            | `'global' \| 'original' \| 'custom'` | `'global'` | Pre-selected choice in the upload optimization modal.                                                                            |
| `defaultMode`              | `'webp' \| 'compress'`               | `'webp'`   | Global optimization mode: convert to WebP or compress in original format.                                                        |
| `webpQuality`              | `1–100`                              | `82`       | Lossy WebP quality.                                                                                                              |
| `jpegQuality`              | `1–100`                              | `80`       | JPEG quality in `compress` mode.                                                                                                 |
| `pngCompressionLevel`      | `0–9`                                | `9`        | PNG compression level in `compress` mode.                                                                                        |
| `webpConversionEnabled`    | `boolean`                            | `true`     | Master toggle for default optimization. Validation and security checks still run when disabled.                                  |
| `fileTypePolicyEnabled`    | `boolean`                            | `true`     | Enforce the extension allow-list, content verification, and filename checks.                                                     |
| `allowedFileExtensions`    | `string[]`                           | `[]`       | Empty uses the recommended default set; a non-empty array replaces it. Unsupported extensions fail config validation at startup. |
| `blockMultipleExtensions`  | `boolean`                            | `true`     | Reject names with risky interior extensions such as `shell.php.jpg`.                                                             |
| `randomizeStoredFilenames` | `boolean`                            | `false`    | Replace stored filenames with random tokens.                                                                                     |
| `pdfValidationEnabled`     | `boolean`                            | `true`     | Verify PDF `%PDF-` headers and `%%EOF` trailers.                                                                                 |
| `blockPdfActiveContent`    | `boolean`                            | `true`     | Reject PDFs containing active content such as JavaScript or launch actions.                                                      |
| `maxSvgSizeMb`             | `1–50`                               | `5`        | Maximum SVG size scanned by the plugin. Other upload limits come from the host project.                                          |

The plugin does not define its own general upload size limit. It inherits Strapi's upload limit from `strapi::body` (`formidable.maxFileSize`) or `plugin::upload.sizeLimit` and reports the resolved value in the admin panel.

### Supported file types

| Group     | Supported extensions                                                                     | Default allow-list                   |
| --------- | ---------------------------------------------------------------------------------------- | ------------------------------------ |
| Images    | `jpg`, `jpeg`, `png`, `gif`, `webp`, `avif`, `bmp`, `tif`, `tiff`, `heic`, `heif`, `svg` | All images                           |
| Documents | `pdf`, `docx`, `xlsx`, `pptx`, `odt`, `ods`, `odp`, `rtf`, `csv`, `txt`                  | `pdf`, `docx`, `xlsx`, `pptx`, `csv` |
| Video     | `mp4`, `m4v`, `webm`, `ogv`, `mov`                                                       | `mp4`, `webm`, `mov`                 |
| Audio     | `mp3`, `wav`, `ogg`, `oga`, `m4a`, `aac`, `flac`                                         | `mp3`, `wav`, `ogg`, `m4a`           |

Legacy Office formats (`.doc`, `.xls`, `.ppt`) and macro-enabled variants are not supported because they are OLE containers that can carry macros.

## Admin Panel

The plugin adds a **Media Optimizer** section with three tabs:

- **Upload optimization** — default upload choice, global mode, quality/compression settings, allowed file extensions, PDF/SVG validation, multiple-extension blocking, and filename randomization.
- **Convert existing** — stats, search and MIME filtering, pagination, per-file and batch conversion to WebP, and a savings summary.
- **Migration** — Local → S3 migration, URL Rewrite (preview and database apply), S3 Batch Copy (with progress and CSV report), and prefix-scoped S3 delete.

### Permissions

Grant access under **Settings → Roles → Media Optimizer**:

| Action                                            | Unlocks                               |
| ------------------------------------------------- | ------------------------------------- |
| `settings.read` / `settings.update`               | View / save plugin settings           |
| `conversion.list` / `conversion.convert`          | View / run bulk WebP conversion       |
| `migration.preview` / `migration.replace-urls`    | Preview / apply database URL rewrites |
| `migration.local-to-cloud`                        | Migrate local files to S3             |
| `migration.batch-copy` / `migration.batch-delete` | S3 batch copy / prefix-scoped delete  |

## Security Model

- **Default-deny upload policy** — extensions must be explicitly allowed, and only types the plugin can verify are configurable.
- **Content verification** — files are sniffed with `file-type` and must match their claimed extension; empty and unreadable files are rejected.
- **Executable and script blocking** — executable signatures, script prefixes, embedded PHP, and dangerous polyglot patterns are refused regardless of extension.
- **Filename checks** — path traversal and risky multiple-extension patterns are rejected; stored filenames can optionally be randomized.
- **SVG scanning** — parses raw and entity-decoded text, rejecting scripts, event handlers, embedded content, animation elements, external references, DTD entities, and executable data URLs. Valid SVGs remain SVG.
- **PDF scanning** — verifies PDF header/trailer structure, checks content actually matches the extension, and blocks active PDF content when enabled.
- **Upload service guard** — validation is installed around Strapi's upload service after authentication and permission checks, so other upload entry points cannot bypass it.

> [!IMPORTANT]
> With Strapi's local upload provider, files are served from `public/uploads` inside the web root. Configure your web server or reverse proxy to serve uploads as static content only, with script execution disabled, or use an object storage provider with safe response headers.

> [!NOTE]
> SVG and PDF validation is defense-in-depth content scanning, not full sanitization or parsing of every document feature. Keep Strapi, this plugin, and `sharp`/libvips updated.

## Migration Tools

> [!WARNING]
> Migration and delete operations can modify your database or permanently remove stored files. Back up your database and buckets before running bulk operations, and test against a staging environment first.

- **Local → S3** — uploads files under `public/uploads` to S3 in batches, optionally preserving Strapi folder structure and deleting local copies after upload, and rewrites local URLs and the Strapi `provider` field in the database.
- **URL Rewrite** — previews affected media records, then replaces a URL prefix in the database.
- **S3 Batch Copy** — copies objects from a source bucket/prefix to a destination bucket/prefix, supports separate destination credentials or regions for cross-account copies, tracks progress, and exports a CSV report.
- **S3 Delete** — deletes objects under a bucket/prefix in batches with confirmation/stop controls.

S3 credentials entered in the admin panel are sent with the migration requests and are not persisted by the plugin.

## Development

```bash
pnpm install
pnpm test            # vitest unit tests
pnpm test:watch      # vitest in watch mode
pnpm test:ts:front   # type-check admin
pnpm test:ts:back    # type-check server
pnpm test:ts:tests   # type-check tests
pnpm lint            # oxlint
pnpm lint:fix        # oxlint with fixes
pnpm fmt:check       # format check
pnpm fmt             # format files
pnpm build           # build dist/
pnpm watch           # watch plugin build
pnpm watch:link      # watch + link for local development
pnpm verify          # run Strapi plugin verification
```

### Project structure

```text
admin/src/            Admin plugin UI: settings, upload override modal, conversion, and migration panels
server/src/           Strapi server plugin: config, routes, controllers, services, upload guard, and validators
server/src/middlewares/
                      File-type policy, SVG/PDF scanning, filename safety, upload-size resolution, and guards
server/tests/         Vitest coverage for upload security, optimization, PDF scanning, conversions, and S3 limits
```

## Known Warnings

- `webpsave_buffer: no property named 'smart_deblock'` — harmless on `libvips < 8.14.5`; conversions still succeed.

## Credits

- [strapi-plugin-media-webp-convertor](https://github.com/giri943/strapi-plugin-media-webp-convertor)
- [strapi-plugin-image-optimizer](https://github.com/frkntmbs/strapi-plugin-image-optimizer)
