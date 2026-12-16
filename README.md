<img src="assets/logo.svg" width="72" height="72" alt="Media Optimizer icon" />

# Media Optimizer

Strapi 5 plugin for automatic media optimization, bulk conversion, and storage migration.

Media Optimizer converts uploaded raster images to WebP (or compresses them in their original format), provides per-upload optimization controls in the Media Library, and includes admin tools for bulk WebP conversion and S3/local storage migration.

New to WebP? See Strapi's [Developer's Guide to WebP](https://strapi.io/blog/developer-guide-webp).

Built on top of [strapi-plugin-media-webp-convertor](https://github.com/giri943/strapi-plugin-media-webp-convertor) with per-upload controls ported from [strapi-plugin-image-optimizer](https://github.com/frkntmbs/strapi-plugin-image-optimizer).

## Features

- **Automatic image optimization** — converts uploaded raster images to WebP or compresses them while keeping their original format (JPEG, PNG, WebP, TIFF). Next-gen formats (AVIF, JXL), SVGs, and non-image uploads pass through untouched.
- **Per-upload override modal** — choose `Apply global settings`, `Keep original`, or `Custom` (format, quality/compression, aspect-ratio resize) inside the Media Library upload flow.
- **Bulk conversion** — find and convert existing non-WebP assets in place, with search, MIME filtering, progress, and savings summary.
- **Migration tools** — upload local files to S3, rewrite database URL prefixes, copy S3 objects in batches, and delete prefix-scoped S3 objects.
- **Admin settings** — configure optimization defaults and quality settings from the Strapi admin panel.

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

Enable the plugin as shown above, then configure optimization defaults and quality settings in the admin panel.

### Full config example

```ts
export default () => ({
  'media-optimizer': {
    enabled: true,
    config: {
      defaultChoice: 'global', // 'global' | 'original' | 'custom'
      defaultMode: 'webp', // 'webp' | 'compress'
      webpQuality: 82, // 1–100
      jpegQuality: 80, // 1–100 (used in 'compress' mode)
      pngCompressionLevel: 9, // 0–9 (used in 'compress' mode)
      webpConversionEnabled: true, // false defaults to keeping originals
      convertAnimatedGifs: false, // true enables animated GIF → WebP conversion
    },
  },
});
```

### Options

| Key                     | Type                                 | Default    | Description                                                               |
| ----------------------- | ------------------------------------ | ---------- | ------------------------------------------------------------------------- |
| `defaultChoice`         | `'global' \| 'original' \| 'custom'` | `'global'` | Pre-selected choice in the upload optimization modal.                     |
| `defaultMode`           | `'webp' \| 'compress'`               | `'webp'`   | Global optimization mode: convert to WebP or compress in original format. |
| `webpQuality`           | `1–100`                              | `82`       | Lossy WebP quality.                                                       |
| `jpegQuality`           | `1–100`                              | `80`       | JPEG quality in `compress` mode.                                          |
| `pngCompressionLevel`   | `0–9`                                | `9`        | PNG compression level in `compress` mode.                                 |
| `webpConversionEnabled` | `boolean`                            | `true`     | Master toggle for default optimization.                                   |
| `convertAnimatedGifs`   | `boolean`                            | `false`    | Convert animated GIFs to animated WebP (off by default — CPU/RAM heavy).  |

The plugin does not define its own upload size limit. It inherits Strapi's upload limit from `strapi::body` (`formidable.maxFileSize`) or `plugin::upload.sizeLimit`.

## Admin Panel

The plugin adds a **Media Optimizer** section with three tabs:

- **Upload optimization** — default upload choice, global mode, and WebP/JPEG/PNG quality settings.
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
server/src/           Strapi server plugin: config, routes, controllers, services, and upload guard
server/src/middlewares/
                      Image optimization helpers, per-file preferences, and upload-size resolution
server/tests/         Vitest coverage for upload optimization, routing, conversions, and S3 limits
```

## Known Warnings

- `webpsave_buffer: no property named 'smart_deblock'` — harmless on `libvips < 8.14.5`; conversions still succeed.

## Credits

- [strapi-plugin-media-webp-convertor](https://github.com/giri943/strapi-plugin-media-webp-convertor)
- [strapi-plugin-image-optimizer](https://github.com/frkntmbs/strapi-plugin-image-optimizer)
