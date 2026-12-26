// Read-only Planning Center Services API client. Never writes to Planning Center.
import { localDate } from '../engine/dates.js';

const BASE = 'https://api.planningcenteronline.com/services/v2';

export class PcoClient {
  constructor({ id, secret, base = BASE }) {
    const ID = String(id || '').trim();
    const SECRET = String(secret || '').trim();
    if (!ID || !SECRET) throw new Error('Set PCO_CLIENT_ID and PCO_CLIENT_SECRET');
    this.base = base;
    this.auth = 'Basic ' + Buffer.from(`${ID}:${SECRET}`).toString('base64');
    this.rateCount = 0;
    this.rateLimit = 100;
    this.ratePeriod = 20;
    this.pageSize = 100;
  }

  async request(path, attempt = 0) {
    if (this.rateCount >= this.rateLimit - 5) {
      console.log(`  rate limit reached (${this.rateCount}/${this.rateLimit}), waiting ${this.ratePeriod}s`);
      await sleep(this.ratePeriod * 1000);
      this.rateCount = 0;
    }
    const res = await fetch(this.base + path, {
      headers: { Authorization: this.auth, Accept: 'application/json', 'User-Agent': 'worship-scheduler' },
    });
    const header = (name, fallback) => {
      const v = Number(res.headers && res.headers.get && res.headers.get(name));
      return Number.isFinite(v) && v > 0 ? v : fallback;
    };
    this.rateLimit = header('X-PCO-API-Request-Rate-Limit', this.rateLimit);
    this.ratePeriod = header('X-PCO-API-Request-Rate-Period', this.ratePeriod);
    this.rateCount = header('X-PCO-API-Request-Rate-Count', this.rateCount + 1);
    if (res.status === 429 && attempt < 5) {
      const wait = header('Retry-After', 5);
      console.warn(`  throttled, waiting ${wait}s`);
      await sleep(Math.min(wait, 60) * 1000);
      this.rateCount = 0;
      return this.request(path, attempt + 1);
    }
    return res;
  }

  async get(path) {
    const res = await this.request(path);
    if (!res.ok) {
      const body = await res.text();
      const err = new Error(`GET ${path.split('?')[0]} -> ${res.status} ${body.slice(0, 200)}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  async getAll(path, options = {}) {
    const perPage = options.perPage || 100;
    const out = [];
    for (let offset = 0; offset < 5000; offset += perPage) {
      const sep = path.includes('?') ? '&' : '?';
      const body = await this.get(`${path}${sep}per_page=${perPage}&offset=${offset}`);
      const rows = body.data || [];
      out.push(...rows);
      let stop = rows.length < perPage;
      if (options.map) {
        for (const row of rows) {
          options.map(row);
          if (options.stop && options.stop()) {
            stop = true;
            break;
          }
        }
      }
      if (stop) break;
    }
    return out;
  }

  async rawServiceTypes() {
    return this.getAll('/service_types');
  }

  async serviceTypes() {
    const rows = await this.rawServiceTypes();
    return rows.map((r) => ({
      id: String(r.id),
      name: (r.attributes && r.attributes.name) || '',
      folderId: (r.relationships && r.relationships.parent && r.relationships.parent.data && String(r.relationships.parent.data.id)) || '',
    }));
  }

  // All Planning Center service type folders (including campus folders).
  async folders() {
    return this.getAll('/folders');
  }

  async campuses() {
    try {
      return await this.getAll('/campuses');
    } catch (err) {
      return [];
    }
  }

  async folderServiceTypeIds(folderId) {
    const rows = await this.getAll(`/folders/${folderId}/service_types`);
    return rows.map((r) => String(r.id));
  }

  async allPeople() {
    const rows = await this.getAll('/people');
    return rows
      .map((p) => ({
        id: String(p.id),
        fullName: String((p.attributes && p.attributes.full_name) || '').replace(/\s+/g, ' ').trim(),
      }))
      .filter((p) => p.fullName);
  }

  // Plans from afterISO that start on or before stopDate (YYYY-MM-DD).
  async plansWindow(serviceTypeId, afterISO, stopDate) {
    const out = [];
    const path = `/service_types/${serviceTypeId}/plans?filter=after&after=${encodeURIComponent(afterISO)}&order=sort_date`;
    await this.getAll(path, {
      map: (p) => {
        const a = p.attributes || {};
        const date = localDate(a.sort_date);
        out.push({
          id: String(p.id),
          date,
          sortDate: a.sort_date || '',
          title: a.title || '',
        });
      },
      stop: () => {
        const last = out[out.length - 1];
        return !!last && last.date > stopDate;
      },
    });
    return out.filter((p) => p.date && p.date <= stopDate).sort((a, b) => a.date.localeCompare(b.date));
  }

  async planTimes(serviceTypeId, planId) {
    const paths = [
      `/plans/${planId}/plan_times`,
      `/service_types/${serviceTypeId}/plans/${planId}/plan_times`,
    ];
    for (const path of paths) {
      try {
        const rows = await this.getAll(path);
        return rows
          .map((t) => t.attributes || t)
          .filter((a) => a.starts_at)
          .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
          .map((a) => ({
            startsAt: new Date(a.starts_at).toISOString(),
            endsAt: a.ends_at ? new Date(a.ends_at).toISOString() : null,
            timeType: a.time_type || 'service',
            name: a.name || '',
          }));
      } catch (err) {
        // try the next path
      }
    }
    return [];
  }

  async teamMembers(serviceTypeId, planId) {
    const paths = [
      `/service_types/${serviceTypeId}/plans/${planId}/team_members`,
      `/plans/${planId}/team_members`,
    ];
    for (const path of paths) {
      try {
        return await this.getAll(path);
      } catch (err) {
        // try the next path
      }
    }
    return [];
  }

  async blockouts(personId) {
    const rows = await this.getAll(`/people/${personId}/blockouts`);
    return rows.map((b) => {
      const a = b.attributes || {};
      return {
        starts_at: a.starts_at,
        ends_at: a.ends_at,
        reason: a.reason || '',
        description: a.description || '',
        repeat_frequency: a.repeat_frequency || 'no_repeat',
        repeat_interval: a.repeat_interval || null,
        repeat_period: a.repeat_period || null,
        repeat_until: a.repeat_until || null,
      };
    });
  }

  async schedules(personId) {
    const rows = await this.getAll(`/people/${personId}/schedules?filter=future&order=starts_at`);
    return rows.map((row) => {
      const a = row.attributes || {};
      const rel = row.relationships || {};
      return {
        date: localDate(a.sort_date),
        sortDate: a.sort_date || '',
        status: a.status || '',
        serviceTypeId: rel.service_type && rel.service_type.data ? String(rel.service_type.data.id) : '',
        serviceTypeName: a.service_type_name || '',
        teamName: a.team_name || '',
        position: a.team_position_name || '',
        planId: rel.plan && rel.plan.data ? String(rel.plan.data.id) : '',
      };
    });
  }

  // Planning Center team names for each position in this service type.
  // Returns { "Audio": ["Audio/Visual"], "Drums": ["Band"], ... }.
  async positionTeams(serviceTypeId) {
    const out = {};
    const teamNameById = new Map();
    let teams = [];
    let positions = [];
    try {
      teams = await this.getAll(`/service_types/${serviceTypeId}/teams`);
    } catch (err) {
      return out;
    }
    for (const team of teams) {
      const id = String(team.id);
      const name = String((team.attributes && team.attributes.name) || '').replace(/\s+/g, ' ').trim();
      if (id && name) teamNameById.set(id, name);
    }
    try {
      positions = await this.getAll(`/service_types/${serviceTypeId}/team_positions`);
    } catch (err) {
      positions = [];
    }
    for (const tp of positions) {
      const name = String((tp.attributes && tp.attributes.name) || '').replace(/\s+/g, ' ').trim();
      const rel = tp.relationships || {};
      const teamId = rel.team && rel.team.data ? String(rel.team.data.id) : '';
      const teamName = teamNameById.get(teamId) || '';
      if (!name || !teamName) continue;
      if (!out[name]) out[name] = [];
      if (!out[name].includes(teamName)) out[name].push(teamName);
    }
    return out;
  }

  // Everyone on the folder's teams, with the positions they are assigned to.
  async roster(serviceTypeId) {
    const peopleById = new Map();
    const positionsById = new Map();
    const assignments = [];
    const teamPeople = new Map();
    const teams = await this.getAll(`/service_types/${serviceTypeId}/teams`);
    let allPositions = [];
    try {
      allPositions = await this.getAll(`/service_types/${serviceTypeId}/team_positions`);
    } catch (err) {
      allPositions = [];
    }
    for (const tp of allPositions) {
      positionsById.set(String(tp.id), String((tp.attributes && tp.attributes.name) || '').replace(/\s+/g, ' ').trim());
    }
    for (const team of teams) {
      const teamId = String(team.id);
      const teamName = (team.attributes && team.attributes.name) || '';
      let members = [];
      try {
        members = await this.getAll(`/teams/${teamId}/people`);
      } catch (err) {
        members = [];
      }
      for (const p of members) {
        const id = String(p.id);
        const name = String((p.attributes && p.attributes.full_name) || '').replace(/\s+/g, ' ').trim();
        if (!name) continue;
        peopleById.set(id, name);
        if (!teamPeople.has(id)) teamPeople.set(id, { id, name, teamName });
      }
      try {
        const rows = await this.getAll(`/teams/${teamId}/person_team_position_assignments`);
        for (const a of rows) {
          const rel = a.relationships || {};
          const personId = rel.person && rel.person.data ? String(rel.person.data.id) : '';
          const posId = rel.team_position && rel.team_position.data ? String(rel.team_position.data.id) : '';
          if (personId && posId) assignments.push({ personId, posId });
        }
      } catch (err) {
        // positions may be unavailable with this token; plan history fills them in
      }
    }
    const rosterByPerson = new Map();
    const ensure = (personId, name) => {
      if (!rosterByPerson.has(personId)) rosterByPerson.set(personId, { personId, name: name || peopleById.get(personId) || '', positions: [] });
      return rosterByPerson.get(personId);
    };
    for (const p of teamPeople.values()) ensure(p.id, p.name);
    for (const a of assignments) {
      const rec = ensure(a.personId);
      const pos = positionsById.get(a.posId);
      if (pos && rec.name && !rec.positions.includes(pos)) rec.positions.push(pos);
    }
    return [...rosterByPerson.values()].filter((r) => r.name);
  }
}

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}
