/**
 * L6: one place for the Facebook Graph API version.
 * v21.0 is removed on 2027-01-21; v26.0 (released 2026-07-29) is current.
 * Fields used — posts: id, message, full_picture, attachments{type,media,url},
 * created_time, permalink_url; me/accounts; oauth/access_token; {post}/comments —
 * are unchanged in v22–v26 (those versions only removed New Pages Experience page
 * fields and Insights metrics we don't use).
 */
export const GRAPH_VER = 'v26.0';
