const fs = require('fs');

const FRONTEND_CONFIG_FILE_NAME = 'mempool-frontend-config.json';

let configContent;

// Read frontend config 
try {
    const rawConfig = fs.readFileSync(FRONTEND_CONFIG_FILE_NAME);
    configContent = JSON.parse(rawConfig);
    console.log(`${FRONTEND_CONFIG_FILE_NAME} file found, using provided config`);
} catch (e) {
    console.log(e);
    if (e.code !== 'ENOENT') {
      throw new Error(e);
  } else {
      console.log(`${FRONTEND_CONFIG_FILE_NAME} file not found, using default config`);
  }
}

const { mainnet, ...networks } = require('./proxy.conf.networks');
const { BASE_MODULE, ROOT_NETWORK } = configContent || {};
const root = networks[ROOT_NETWORK] || (BASE_MODULE === 'liquid' ? networks.liquid : mainnet);

let PROXY_CONFIG = [];

for (const [network, ports] of Object.entries(networks)) {
  PROXY_CONFIG.push(...[
    {
      context: [`/${network}/api/v1/**`],
      target: `http://127.0.0.1:${ports.backend}`,
      secure: false,
      ws: true,
      changeOrigin: true,
      proxyTimeout: 30000,
      pathRewrite: {
          [`^/${network}`]: ""
      },
    },
    {
      context: [`/${network}/api/**`],
      target: `http://127.0.0.1:${ports.esplora}`,
      secure: false,
      changeOrigin: true,
      proxyTimeout: 30000,
      pathRewrite: {
          [`^/${network}/api`]: ""
      },
    },
  ]);
}

PROXY_CONFIG.push(...[
  /* Optional proxy to route dev to official acceleration services
  {
    context: ['/api/v1/services/accelerator/**'],
    target: `https://mempool.space/api/v1/services/accelerator/`,
    secure: false,
    changeOrigin: true,
    proxyTimeout: 30000,
    pathRewrite: {
      "^/api/v1/services/accelerator": ""
    },
  },
  */
  {
    context: ['/api/v1/services/**'],
    target: `http://localhost:9000`,
    secure: false,
    ws: true,
    changeOrigin: true,
    proxyTimeout: 30000,
  },
  {
    context: ['/api/v1/**'],
    target: `http://127.0.0.1:${root.backend}`,
    secure: false,
    ws: true,
    changeOrigin: true,
    proxyTimeout: 30000,
  },
  {
    context: ['/api/**'],
    target: `http://127.0.0.1:${root.esplora}`,
    secure: false,
    changeOrigin: true,
    proxyTimeout: 30000,
    pathRewrite: {
        "^/api": ""
    },
  }
]);

console.log(PROXY_CONFIG);

module.exports = PROXY_CONFIG;