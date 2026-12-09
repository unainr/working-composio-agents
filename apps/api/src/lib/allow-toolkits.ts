export const ALLOWED_TOOLKITS = [
  "gmail",
  "slack",
  "notion",
  "googledocs",
  "instagram",
  "twitter",
  "linear",
  "reddit",
  "googlemeet",
  "linkedin",
  "discord",
  "airtable",
  "github",
  "whatsapp",
  "apollo",
  "miro",
  "canva",
  "telegram",
  "figma",
] as const;

export type ToolkitSlug = (typeof ALLOWED_TOOLKITS)[number];

export const isToolkitSlug = (slug: string): slug is ToolkitSlug =>
	(ALLOWED_TOOLKITS as readonly string[]).includes(slug);

