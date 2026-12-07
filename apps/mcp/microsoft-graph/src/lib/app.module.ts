import { Module } from '@nestjs/common';
import { McpStdioModule } from '@onivoro/server-mcp';
import { AuthService } from './auth/auth.service';
import { GraphService } from './graph/graph.service';
import { ResolverService } from './graph/resolver.service';
import { StateService } from './state.service';
import { ChannelTools } from './tools/channel.tools';
import { ChatTools } from './tools/chat.tools';
import { FileTools } from './tools/file.tools';
import { MeetingTools } from './tools/meeting.tools';
import { MessageTools } from './tools/message.tools';
import { PeopleTools } from './tools/people.tools';
import { SystemTools } from './tools/system.tools';

const { version } = require('../../package.json');

const instructions = `Microsoft Teams over Microsoft Graph, acting as the signed-in user.
- Start with whats_new or list_chats. If a tool reports "Not signed in", call login; if it reports a missing scope, call auth_status and relay what it says.
- Tools accept names where they take a chat, person, team or channel; IDs from earlier results are faster and unambiguous.
- Message text is Markdown. Mention people with <at>name or email</at>.
- Everything sent or edited appears under the user's own name: confirm wording and recipient before sending unless told otherwise.
- Not possible through Graph: joining calls, the Activity feed, channel unread state, and live push (poll with whats_new).`;

@Module({
  imports: [
    McpStdioModule.registerAndServeStdio({
      metadata: {
        name: 'app-mcp-microsoft-graph',
        version,
        description: 'Microsoft Teams via Microsoft Graph',
        instructions,
      },
      // Local single-user server: Graph's own error text (missing scope, not signed in) is what the user needs.
      exposeErrorMessages: true,
    }),
  ],
  providers: [
    AuthService,
    GraphService,
    ResolverService,
    StateService,
    SystemTools,
    ChatTools,
    ChannelTools,
    MessageTools,
    PeopleTools,
    FileTools,
    MeetingTools,
  ],
})
export class AppModule {}
