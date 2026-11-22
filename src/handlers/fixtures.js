import { json, cors, publicJson } from '../lib/response.js';
import { edgeCached, edgeKey } from '../lib/cache.js';

const LEAGUES = 'PL,PD,BL1,SA';
const LEAGUE_NAMES = { PL: 'Premier League', PD: 'La Liga', BL1: 'Bundesliga', SA: 'Serie A' };

/**
 * H3: every visitor used to trigger a football-data.org call with the owner's key
 * (free tier ≈ 10 req/min). Responses are now cached at the edge for 60 s (30 s
 * while a match is live), and upstream failures are cached for 30 s too, so a
 * flood of requests can't get the key throttled or suspended.
 */
export async function handleFixtures(request, env, ctx) {
  if (request.method === 'OPTIONS') return cors();

  const apiKey = env.FOOTBALL_API_KEY;
  if (!apiKey) return json({ matches: [], error: 'No API key' });

  return edgeCached(request, env, ctx, edgeKey(request, '/api/fixtures'),
    () => fetchFixtures(apiKey),
    { onLimited: () => json({ matches: [], error: 'Too many requests' }, 429) });
}

async function fetchFixtures(apiKey) {

  const today    = new Date();
  const dayAfter = new Date(today.getTime() + 2 * 86400000);
  const fmt      = d => d.toISOString().split('T')[0];

  try {
    const r = await fetch(
      `https://api.football-data.org/v4/matches?competitions=${LEAGUES}&dateFrom=${fmt(today)}&dateTo=${fmt(dayAfter)}`,
      { headers: { 'X-Auth-Token': apiKey }, signal: AbortSignal.timeout(10000) }
    );
    if (!r.ok) {
      console.error('Fixtures upstream status:', r.status);
      return publicJson({ matches: [], error: 'Upstream unavailable' }, 30);
    }
    const data = await r.json();
    const matches = (data.matches || []).map(m => {
      const isLive = ['IN_PLAY', 'PAUSED', 'LIVE'].includes(m.status);
      const homeScore = isLive
        ? (m.score?.regularTime?.home ?? m.score?.halfTime?.home ?? m.score?.fullTime?.home ?? null)
        : (m.score?.fullTime?.home ?? m.score?.halfTime?.home ?? null);
      const awayScore = isLive
        ? (m.score?.regularTime?.away ?? m.score?.halfTime?.away ?? m.score?.fullTime?.away ?? null)
        : (m.score?.fullTime?.away ?? m.score?.halfTime?.away ?? null);
      return {
        id: m.id, league: LEAGUE_NAMES[m.competition?.code] || m.competition?.name || '',
        leagueCode: m.competition?.code || '',
        home: m.homeTeam?.shortName || m.homeTeam?.name || '?',
        away: m.awayTeam?.shortName || m.awayTeam?.name || '?',
        status: m.status, homeScore, awayScore, utcDate: m.utcDate, minute: m.minute ?? null,
      };
    });
    const anyLive = matches.some(m => ['IN_PLAY', 'PAUSED', 'LIVE'].includes(m.status));
    return publicJson({ matches }, anyLive ? 30 : 60);
  } catch (err) {
    console.error('Fixtures error:', err);
    return publicJson({ matches: [], error: 'Upstream unavailable' }, 30);
  }
}
