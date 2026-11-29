// The signed link-access cookie is shared by the proxy (a cheap presence
// check) and the web access layer (HMAC verification). Kept dependency-free so
// the proxy does not have to import the database-backed access module.
export const LINK_ACCESS_COOKIE = "spektrum_link_access" as const;
