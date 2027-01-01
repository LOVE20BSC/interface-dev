declare const __E2E__: boolean;
declare const __LOCAL__: boolean;
declare const __DEPLOYMENT__: {
  target: 'dev' | 'test' | 'prod';
  network: string;
  chainId: number;
  rpc: string;
  block: number;
  addresses: Record<string, import('viem').Address>;
  digest: string;
};
declare const __SCENARIOS__: {
  round: string;
  roles: Array<{ id: string; name: string; address: import('viem').Address; memberId: string }>;
};
declare module 'virtual:receipt-abis' {
  const loaders: Partial<Record<string, () => Promise<import('viem').Abi>>>;
  export default loaders;
}
interface Window {
  ethereum?: import('viem').EIP1193Provider;
}
