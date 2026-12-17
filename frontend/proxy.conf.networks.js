/** backend ports come from /production confs
 *  esplora ports come from default values per network in mempool/electrs
 */
module.exports = {
  mainnet: { backend: 8999, esplora: 3000 },
  testnet: { backend: 8997, esplora: 3001 },
  regtest : { backend: 8989, esplora: 3002 },
  signet: { backend: 8995, esplora: 3003 },
  testnet4: { backend: 8990, esplora: 3004 },
  liquid: { backend: 8998, esplora: 3000 },
  liquidtestnet: { backend: 8994, esplora: 3001 },
};
