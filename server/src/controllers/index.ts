import settings from './settings';
import migration from './migration';
import conversion from './conversion';
import localMigration from './local-migration';

const controllers: Record<string, any> = {
  settings,
  migration,
  conversion,
  localMigration,
};

export default controllers;
