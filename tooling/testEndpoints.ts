// Both the Playwright runner and its Vite server must use dedicated ports.
export function testEndpoints(rpc: string, webPort: string) {
  const endpoint = new URL(rpc);
  function allowed(port: string) {
    return (
      /^[1-9][0-9]{3,4}$/.test(port) &&
      Number(port) >= 1024 &&
      Number(port) <= 65535 &&
      !['8545', '8571', '5190'].includes(port)
    );
  }
  if (
    !['http:', 'https:'].includes(endpoint.protocol) ||
    !['127.0.0.1', 'localhost'].includes(endpoint.hostname) ||
    !allowed(endpoint.port) ||
    endpoint.pathname !== '/' ||
    endpoint.search ||
    endpoint.hash ||
    endpoint.username ||
    endpoint.password
  )
    throw Error('Browser tests require a dedicated local Anvil port');
  if (!allowed(webPort) || webPort === endpoint.port) throw Error('Invalid E2E_PORT');
  return { endpoint, port: Number(webPort) };
}
