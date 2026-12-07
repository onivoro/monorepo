import assert from 'node:assert/strict';
import { featureReport, hasFeature } from './features';
import { messagePath, pickOne } from './resolver.service';
import {
  bodyToMarkdown,
  chatLabel,
  isUnread,
  markdownToHtml,
  mentionTargets,
  shapeMessage,
  vttToText,
} from './shape';

test('Teams HTML becomes Markdown, with mentions, emoji and attachments handled', () => {
  const html =
    '<p>Hi <at id="0">Dana Smith</at>, <strong>ship it</strong> <emoji id="smile" alt="🙂" title="Smile"></emoji></p>' +
    '<ul><li>one</li><li>two</li></ul><attachment id="abc"></attachment><img src="https://graph/hosted" alt="chart">';
  const md = bodyToMarkdown({ contentType: 'html', content: html });
  assert.match(md, /Hi @Dana Smith, \*\*ship it\*\* 🙂/);
  assert.match(md, /-\s+one\n-\s+two/);
  assert.match(md, /\[image: chart\]/);
  assert.doesNotMatch(md, /attachment|abc/);
});

test('plain-text bodies pass through', () => {
  assert.equal(
    bodyToMarkdown({ contentType: 'text', content: ' a < b ' }),
    'a < b',
  );
});

test('Markdown becomes HTML and keeps <at> tags for mention resolution', () => {
  const html = markdownToHtml('**done** <at>dana@example.com</at>\nnext line');
  assert.match(html, /<strong>done<\/strong> <at>.*<\/at><br>next line/);
  // Markdown autolinks the email inside the tag; the mention target must still be the bare address.
  assert.deepEqual(
    mentionTargets(html).map((t) => t.ref),
    ['dana@example.com'],
  );
  assert.deepEqual(
    mentionTargets(markdownToHtml('ping <at>@Dana Smith</at>')).map(
      (t) => t.ref,
    ),
    ['Dana Smith'],
  );
});

test('shapeMessage trims a chatMessage', () => {
  const shaped = shapeMessage({
    id: '1',
    messageType: 'message',
    createdDateTime: '2026-12-01T10:00:00Z',
    from: { user: { displayName: 'Dana' } },
    importance: 'normal',
    body: { contentType: 'html', content: '<p>see file</p>' },
    attachments: [
      {
        contentType: 'reference',
        name: 'a.pdf',
        contentUrl: 'https://x/a.pdf',
      },
      {
        contentType: 'messageReference',
        content: JSON.stringify({
          messageId: '0',
          messagePreview: 'earlier',
          messageSender: { user: { displayName: 'Lee' } },
        }),
      },
    ],
    reactions: [
      { reactionType: '👍' },
      { reactionType: '👍' },
      { reactionType: 'heart' },
    ],
  });
  assert.deepEqual(shaped.files, [{ name: 'a.pdf', url: 'https://x/a.pdf' }]);
  assert.deepEqual(shaped.inReplyTo, {
    id: '0',
    from: 'Lee',
    preview: 'earlier',
  });
  assert.deepEqual(shaped.reactions, { '👍': 2, heart: 1 });
  assert.equal(shaped.text, 'see file');
  assert.equal(shaped.importance, undefined);
});

test('system events are summarised, not rendered', () => {
  const shaped = shapeMessage({
    id: '2',
    messageType: 'systemEventMessage',
    eventDetail: {
      '@odata.type': '#microsoft.graph.membersAddedEventMessageDetail',
    },
  });
  assert.equal(shaped.system, 'membersAddedEventMessageDetail');
});

test('chat label and unread state', () => {
  const chat = {
    chatType: 'oneOnOne',
    members: [
      { userId: 'me', displayName: 'Lee' },
      { userId: 'u2', displayName: 'Dana' },
    ],
    lastMessagePreview: {
      createdDateTime: '2026-12-02T10:00:00Z',
      from: { user: { id: 'u2' } },
    },
    viewpoint: { lastMessageReadDateTime: '2026-12-01T10:00:00Z' },
  };
  assert.equal(chatLabel(chat, 'me'), 'Dana');
  assert.equal(isUnread(chat, 'me'), true);
  assert.equal(
    isUnread(
      {
        ...chat,
        viewpoint: { lastMessageReadDateTime: '2026-12-03T00:00:00Z' },
      },
      'me',
    ),
    false,
  );
  assert.equal(
    isUnread(
      {
        ...chat,
        lastMessagePreview: {
          ...chat.lastMessagePreview,
          from: { user: { id: 'me' } },
        },
      },
      'me',
    ),
    false,
  );
  assert.equal(chatLabel({ topic: 'Launch', members: [] }, 'me'), 'Launch');
});

test('VTT collapses into speaker lines', () => {
  const vtt =
    'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Dana Smith>Hello</v>\n\n00:00:02.000 --> 00:00:03.000\n<v Dana Smith>there.</v>\n\n00:00:03.000 --> 00:00:04.000\n<v Lee>Hi.</v>\n';
  assert.equal(vttToText(vtt), 'Dana Smith: Hello there.\nLee: Hi.');
});

test('message paths for chats, channel posts and channel replies', () => {
  const chat = {
    kind: 'chat' as const,
    chatId: '19:a@thread.v2',
    base: '/chats/19%3Aa%40thread.v2',
  };
  const channel = {
    kind: 'channel' as const,
    teamId: 't',
    channelId: 'c',
    base: '/teams/t/channels/c',
  };
  assert.equal(messagePath(chat, '5'), '/chats/19%3Aa%40thread.v2/messages/5');
  assert.equal(
    messagePath(channel, '9', '5'),
    '/teams/t/channels/c/messages/5/replies/9',
  );
  assert.throws(() => messagePath(chat, '9', '5'));
});

test('pickOne prefers an exact match and explains ambiguity', () => {
  const items = [{ n: 'General' }, { n: 'General Chat' }, { n: 'Design' }];
  assert.equal(
    pickOne(
      items,
      'general',
      'channel',
      (i) => i.n,
      (i) => i.n,
    ).n,
    'General',
  );
  assert.equal(
    pickOne(
      items,
      'des',
      'channel',
      (i) => i.n,
      (i) => i.n,
    ).n,
    'Design',
  );
  assert.throws(
    () =>
      pickOne(
        items,
        'gen',
        'channel',
        (i) => i.n,
        (i) => i.n,
      ),
    /several channels/,
  );
  assert.throws(
    () =>
      pickOne(
        items,
        'zzz',
        'channel',
        (i) => i.n,
        (i) => i.n,
      ),
    /No channel matches/,
  );
});

test('baseline User.Read access unlocks nothing and reports what to request', () => {
  const report = featureReport(['User.Read']);
  assert.deepEqual(report.available, []);
  assert.ok(report.missingRecommendedScopes.includes('Chat.ReadWrite'));
  assert.equal(hasFeature(['chat.readwrite'], 'send chat messages'), true);
});

test('broader scopes count, and only scopes that unlock something are suggested', () => {
  const granted = [
    'Chat.ReadWrite',
    'Directory.Read.All',
    'Files.Read.All',
    'User.Read.All',
    'Calendars.ReadWrite',
  ];
  const report = featureReport(granted);
  for (const feature of [
    'list teams',
    'list channels',
    'find people',
    'read and download files',
  ]) {
    assert.ok(report.available.includes(feature), feature);
  }
  assert.ok('send files' in report.unavailable);
  assert.deepEqual(report.missingRecommendedScopes, [
    'ChannelMessage.Read.All',
    'ChannelMessage.Send',
    'ChannelMessage.ReadWrite',
    'Presence.Read.All',
    'Presence.ReadWrite',
    'Files.ReadWrite.All',
    'OnlineMeetingTranscript.Read.All',
  ]);
});
