export function matchTopicPattern(pattern: string, topic: string): boolean {
  if (!pattern || !topic) return false;
  const pParts = pattern.split('.');
  const tParts = topic.split('.');
  const pLen = pParts.length;
  const tLen = tParts.length;
  const dp: boolean[][] = Array.from({ length: pLen + 1 }, () => new Array<boolean>(tLen + 1).fill(false));
  dp[0][0] = true;
  for (let i = 1; i <= pLen; i++) {
    if (pParts[i - 1] === '#') dp[i][0] = dp[i - 1][0];
  }
  for (let i = 1; i <= pLen; i++) {
    const pat = pParts[i - 1];
    for (let j = 1; j <= tLen; j++) {
      if (pat === '#') dp[i][j] = dp[i - 1][j] || dp[i][j - 1] || dp[i - 1][j - 1];
      else if (pat === '*' || pat === tParts[j - 1]) dp[i][j] = dp[i - 1][j - 1];
    }
  }
  return dp[pLen][tLen];
}
