# Media Optimizer

Strapi 5 media optimization and upload security plugin.

Built on top of [strapi-plugin-media-webp-convertor](https://github.com/giri943/strapi-plugin-media-webp-convertor) with per-upload controls ported from [strapi-plugin-image-optimizer](https://github.com/frkntmbs/strapi-plugin-image-optimizer).

## Features

- **Set-and-forget optimization** — Converts raster uploads to WebP (or compresses in original format) before storage.
- **Per-upload override modal** — Switch any image between `Global`, `Original`, or `Custom` (format, quality/compression, aspect-ratio resize) at upload time.
- **Upload security** — Default-deny extension allow-list, magic-byte content verification, polyglot/executable blocking, and SVG/PDF active-content scanning. SVG files are validated and kept as SVG; raster images are converted to WebP.
- **Convert existing** — Bulk-convert non-WebP library assets in place with search, type filter, and savings summary.
- **Migration helpers** — Local → S3 upload, DB URL prefix rewrite, and S3 batch copy/delete.

## Requirements

- Strapi **5.x**
- Node **>= 18**
- `sharp` (present in a standard Strapi install)

## Installation

```bash
npm install strapi-media-optimizer
# or
pnpm add strapi-media-optimizer
# or
yarn add strapi-media-optimizer
```

## Setup

### Option 1: Minimal setup (configure via Strapi Admin GUI)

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

Open **Media Optimizer** in the admin sidebar (`/admin/plugins/media-optimizer`) to configure optimization defaults, quality, and allowed file types.

---

### Option 2: Full config setup (`config/plugins.ts`)

Define all defaults in `config/plugins.ts` instead of using the GUI:

```ts
export default ({ env }) => ({
  'media-optimizer': {
    enabled: true,
    config: {
      // --- Upload optimization ---
      defaultChoice: 'global', // 'global' | 'original' | 'custom'
      defaultMode: 'webp', // 'webp' | 'compress'
      webpQuality: 82, // 1–100
      jpegQuality: 80, // 1–100 (used in 'compress' mode)
      pngCompressionLevel: 9, // 0–9 (used in 'compress' mode)
      webpConversionEnabled: true, // false disables default optimization (validation still runs)

      // --- Upload security ---
      fileTypePolicyEnabled: true,
      allowedFileExtensions: [], // [] = recommended set; explicit array replaces it
      blockMultipleExtensions: true, // reject e.g. shell.php.jpg
      randomizeStoredFilenames: false,

      // --- Document validation ---
      pdfValidationEnabled: true,
      blockPdfActiveContent: true, // reject PDFs with JavaScript or /Launch actions
      maxSvgSizeMb: 5, // 1–50 MB
    },
  },
});
```

> **Note:** Settings saved in the Strapi Admin GUI are stored in the Strapi plugin store and take precedence over `config/plugins.ts`.

## Configuration Reference

| Key                        | Type                                 | Default    | Description                                                      |
| -------------------------- | ------------------------------------ | ---------- | ---------------------------------------------------------------- |
| `defaultChoice`            | `'global' \| 'original' \| 'custom'` | `'global'` | Default pre-upload choice                                        |
| `defaultMode`              | `'webp' \| 'compress'`               | `'webp'`   | Global optimization mode                                         |
| `webpQuality`              | `1–100`                              | `82`       | Lossy WebP quality                                               |
| `jpegQuality`              | `1–100`                              | `80`       | JPEG quality in `compress` mode                                  |
| `pngCompressionLevel`      | `0–9`                                | `9`        | PNG compression level in `compress` mode                         |
| `webpConversionEnabled`    | `boolean`                            | `true`     | Master toggle for default optimization                           |
| `fileTypePolicyEnabled`    | `boolean`                            | `true`     | Enforce extension allow-list + magic-byte checks                 |
| `allowedFileExtensions`    | `string[]`                           | `[]`       | Empty = recommended set; non-empty replaces it                   |
| `blockMultipleExtensions`  | `boolean`                            | `true`     | Reject risky double extensions                                   |
| `randomizeStoredFilenames` | `boolean`                            | `false`    | Replace stored filename with a random token                      |
| `pdfValidationEnabled`     | `boolean`                            | `true`     | Verify `%PDF-` header and `%%EOF` trailer                        |
| `blockPdfActiveContent`    | `boolean`                            | `true`     | Reject PDFs containing `/JavaScript` or `/Launch`                |
| `maxSvgSizeMb`             | `1–50`                               | `5`        | Max SVG size scanned (host `strapi::body` owns all other limits) |

## Permissions

Configure under **Settings → Roles → Media Optimizer**:

| Action                                            | Unlocks                         |
| ------------------------------------------------- | ------------------------------- |
| `settings.read` / `settings.update`               | View / save plugin settings     |
| `conversion.list` / `conversion.convert`          | View / run bulk WebP conversion |
| `migration.preview` / `migration.replace-urls`    | Preview / apply DB URL rewrites |
| `migration.local-to-cloud`                        | Migrate local files to S3       |
| `migration.batch-copy` / `migration.batch-delete` | S3 batch copy / delete          |

## Development

```bash
pnpm test            # vitest unit tests
pnpm test:ts:front   # type-check admin
pnpm test:ts:back    # type-check server
pnpm test:ts:tests   # type-check tests
pnpm build           # build dist/
```

## Known Warnings

- `webpsave_buffer: no property named 'smart_deblock'` — harmless on `libvips < 8.14.5`; conversions still succeed.

## Credits

- [strapi-plugin-media-webp-convertor](https://github.com/giri943/strapi-plugin-media-webp-convertor)
- [strapi-plugin-image-optimizer](https://github.com/frkntmbs/strapi-plugin-image-optimizer)
