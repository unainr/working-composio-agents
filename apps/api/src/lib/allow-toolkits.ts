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

export type AllowedToolkit = (typeof ALLOWED_TOOLKITS)[number];