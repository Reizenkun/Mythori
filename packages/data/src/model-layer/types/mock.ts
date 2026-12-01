export type ScriptedReply =
  | { json: unknown }
  | { text: string }
  | { finish: 'length' | 'content-filter'; text?: string };
