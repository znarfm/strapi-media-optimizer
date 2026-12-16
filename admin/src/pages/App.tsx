import { Page } from '@strapi/strapi/admin';
import { Routes, Route } from 'react-router-dom';

import { ALL_PLUGIN_PERMISSIONS } from '../permissions';
import { HomePage } from './HomePage';

const App = () => {
  return (
    <Page.Protect permissions={ALL_PLUGIN_PERMISSIONS}>
      <Routes>
        <Route index element={<HomePage />} />
        <Route path="*" element={<Page.Error />} />
      </Routes>
    </Page.Protect>
  );
};

export { App };
