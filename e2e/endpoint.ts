export const endpoint = new URL(process.env.LOVE20_RPC ?? 'http://127.0.0.1:8571');
if (
  !['http:', 'https:'].includes(endpoint.protocol) ||
  !['127.0.0.1', 'localhost'].includes(endpoint.hostname) ||
  !endpoint.port ||
  endpoint.port === '0' ||
  endpoint.port === '8545' ||
  endpoint.pathname !== '/' ||
  endpoint.search ||
  endpoint.hash ||
  endpoint.username ||
  endpoint.password
) {
  throw Error('Browser tests require a dedicated local Anvil port');
}
