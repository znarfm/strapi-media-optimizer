import { Page } from '@strapi/strapi/admin';
import { Routes, Route } from 'react-router-dom';

import { PLUGIN_ID } from '../pluginId';
import { HomePage } from './HomePage';

const PLUGIN_PERMISSIONS = [{ action: `plugin::${PLUGIN_ID}.settings.read`, subject: null }];

const App = () => {
  return (
    <Page.Protect permissions={PLUGIN_PERMISSIONS}>
      <Routes>
        <Route index element={<HomePage />} />
        <Route path="*" element={<Page.Error />} />
      </Routes>
    </Page.Protect>
  );
};

export { App };
