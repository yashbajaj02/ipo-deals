let activeAccessToken: string | undefined;

export function getActiveUpstoxToken() {
  return activeAccessToken || process.env.UPSTOX_ACCESS_TOKEN || process.env.UPSTOX_ANALYTICS_TOKEN;
}

export function setActiveUpstoxToken(token: string) {
  activeAccessToken = token.trim();
}
