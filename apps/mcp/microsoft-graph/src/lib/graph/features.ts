/**
 * Delegated scopes that unlock each capability (any one of the list is enough).
 * Advisory only: Graph is the authority. Used for `auth_status` and 403 hints.
 *
 * The first scope in each list is the one to ask for; the rest are other scopes Graph also accepts
 * (broader ones included, e.g. Directory.Read.All for listing teams).
 */
export const FEATURES = {
  'read chats': ['Chat.ReadWrite', 'Chat.Read'],
  'send chat messages': ['Chat.ReadWrite', 'ChatMessage.Send'],
  'create chats': ['Chat.ReadWrite', 'Chat.Create'],
  'list teams': [
    'Team.ReadBasic.All',
    'TeamSettings.Read.All',
    'TeamSettings.ReadWrite.All',
    'User.Read.All',
    'User.ReadWrite.All',
    'Directory.Read.All',
    'Directory.ReadWrite.All',
  ],
  'list channels': [
    'Channel.ReadBasic.All',
    'ChannelSettings.Read.All',
    'ChannelSettings.ReadWrite.All',
    'Group.Read.All',
    'Group.ReadWrite.All',
    'Directory.Read.All',
    'Directory.ReadWrite.All',
  ],
  'read channel messages': [
    'ChannelMessage.Read.All',
    'Group.Read.All',
    'Group.ReadWrite.All',
  ],
  'post channel messages': ['ChannelMessage.Send', 'Group.ReadWrite.All'],
  'edit or delete channel messages': [
    'ChannelMessage.ReadWrite',
    'Group.ReadWrite.All',
  ],
  'find people': [
    'User.ReadBasic.All',
    'User.Read.All',
    'User.ReadWrite.All',
    'Directory.Read.All',
    'Directory.ReadWrite.All',
    'People.Read',
  ],
  'read presence': ['Presence.Read.All', 'Presence.Read', 'Presence.ReadWrite'],
  'set presence': ['Presence.ReadWrite'],
  'read and download files': [
    'Files.ReadWrite.All',
    'Files.Read.All',
    'Sites.Read.All',
    'Sites.ReadWrite.All',
  ],
  'send files': [
    'Files.ReadWrite.All',
    'Files.ReadWrite',
    'Sites.ReadWrite.All',
  ],
  'read calendar': ['Calendars.ReadWrite', 'Calendars.Read'],
  'create meetings': ['Calendars.ReadWrite'],
  'meeting transcripts': ['OnlineMeetingTranscript.Read.All'],
  // Graph requires a chat scope AND ChannelMessage.Read.All for chatMessage search; the latter is the gate.
  'search messages': ['ChannelMessage.Read.All'],
} as const;

export type Feature = keyof typeof FEATURES;

/** Scopes that need tenant admin consent; everything else is normally user-consentable. */
export const ADMIN_CONSENT = new Set([
  'ChannelMessage.Read.All',
  'OnlineMeetingTranscript.Read.All',
]);

export function hasFeature(granted: string[], feature: Feature): boolean {
  const have = new Set(granted.map((s) => s.toLowerCase()));
  return FEATURES[feature].some((s) => have.has(s.toLowerCase()));
}

export function featureReport(granted: string[]) {
  const available: string[] = [];
  const unavailable: Record<string, string> = {};
  for (const feature of Object.keys(FEATURES) as Feature[]) {
    if (hasFeature(granted, feature)) available.push(feature);
    else unavailable[feature] = `needs one of: ${FEATURES[feature].join(', ')}`;
  }
  // Ask only for what would unlock something: one scope per capability that is still locked.
  const locked = (Object.keys(FEATURES) as Feature[]).filter(
    (f) => !hasFeature(granted, f),
  );
  const missing = [...new Set(locked.map((f) => FEATURES[f][0] as string))];
  return { available, unavailable, missingRecommendedScopes: missing };
}
