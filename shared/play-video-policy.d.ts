export const playVideoWebOnly: readonly string[];
export function isPlayApp(userAgent?: string): boolean;
export function isPlayVideoWebOnlyPath(path: string): boolean;
export function isYouTubeHost(host: string): boolean;
export function isPlayVideoPayloadForbidden(payload: {platform: string; url: string}): boolean;
