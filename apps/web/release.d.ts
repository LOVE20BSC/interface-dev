type Love20Release = Readonly<{ id: string; commit: string; builtAt: string }>;

interface Window {
  readonly __LOVE20_RELEASE__?: Love20Release;
  readonly __LOVE20_CHECK_RELEASE__?: () => Promise<Love20Release>;
}
