/**
 * Cloudflare adds these two to every answer of a zone, and browsers then report failed requests to it, with the
 * address of the page. An answer that has them already is left alone, and these make a browser forget the old ones.
 */
export const QUIET = {
  NEL: '{"report_to":"none","max_age":0}',
  "Report-To": '{"group":"none","max_age":0,"endpoints":[]}',
} as const;
