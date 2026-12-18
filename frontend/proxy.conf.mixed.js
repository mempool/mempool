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
  PROXY_CONFIG.push({
    context: [`/${network}/api/v1/**`],
    target: `http://localhost:${ports.backend}`,
    secure: false,
    ws: true,
    changeOrigin: true,
    proxyTimeout: 30000,
    pathRewrite: {
        [`^/${network}`]: ""
    },
  });
}

PROXY_CONFIG.push(...[
  {
    context: ['/testnet/api/**', '/testnet4/api/**', '/signet/api/**'],
    target: `https://mempool.space`,
    secure: false,
    changeOrigin: true,
    proxyTimeout: 30000,
  },
  {
    context: ['/liquid/api/**', '/liquidtestnet/api/**'],
    target: `https://liquid.network`,
    secure: false,
    changeOrigin: true,
    proxyTimeout: 30000,
  },
  {
    context: ['/regtest/api/**'],
    target: `http://localhost:${networks.regtest.backend}`,
    secure: false,
    changeOrigin: true,
    proxyTimeout: 30000,
    pathRewrite: {
        "^/regtest/api/": "/api/v1/"
    },
  },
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
    target: `http://localhost:${root.backend}`,
    secure: false,
    ws: true,
    changeOrigin: true,
    proxyTimeout: 30000,
  },
  {
    context: ['/api/**'],
    target: `https://mempool.space`,
    secure: false,
    changeOrigin: true,
    proxyTimeout: 30000,
  }
]);

console.log(PROXY_CONFIG);

module.exports = PROXY_CONFIG;