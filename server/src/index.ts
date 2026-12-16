import bootstrap from './bootstrap';
import register from './register';

import config from './config';
import controllers from './controllers';
import middlewares from './middlewares';
import routes from './routes';
import services from './services';

const plugin: Record<string, any> = {
  register,
  bootstrap,
  config,
  controllers,
  routes,
  services,
  middlewares,
};

export default plugin;
