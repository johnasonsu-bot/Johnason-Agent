import Schema from '@deepseek-ai/schemastery';

export const Config = Schema.object({
  enabled: Schema.boolean().default(false),
  root: Schema.string(),
});
export { name, inject, apply } from './desktop-pilot-plugin.mjs';
