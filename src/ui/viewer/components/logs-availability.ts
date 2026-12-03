/** Production disables the log API; these responses are an expected read-only state, not an error. */
export function logAccessUnavailableMessage(status: number): string | null {
  if (status === 404 || status === 401 || status === 403) {
    return '生产环境已禁用在线日志查看。';
  }
  return null;
}
