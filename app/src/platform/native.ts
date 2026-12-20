import { Channel, invoke } from "@tauri-apps/api/core";
import type { Backend, SourcePartial } from ".";
import type { Source } from "../types";

/** Le Rust attend la source sans les champs propres à l'interface. */
function toCore(s: Source) {
  const { enabled: _e, addedAt: _a, risk: _r, builtin: _b, ...rest } = s;
  return rest;
}

export function createNativeBackend(): Backend {
  return {
    name: "native",
    diskTimeshift: true,
    loadSource: (source, force, onPartial) => {
      const onPartialChannel = new Channel<SourcePartial>();
      if (onPartial) onPartialChannel.onmessage = onPartial;
      return invoke("load_source", { source: toCore(source), force, onPartial: onPartialChannel });
    },
    previewSource: (source) => invoke("preview_source", { source: toCore(source) }),
    removeSource: (id, purge) => invoke("remove_source", { id, purge }),
    loadEpg: (urls, force) => invoke("load_epg", { urls, force }),
    programmes: (channels, from, to) => invoke("programmes", { channels, from, to }),
    catchupUrl: (channel, start, stop) => invoke("catchup_url", { channel, start, stop }),
    searchProgrammes: (query, limit) => invoke("search_programmes", { query, limit }),
    vodQuery: (query) => invoke("vod_query", { query }),
    vodFacets: (kind, preferLanguages, includeAdult) => invoke("vod_facets", { kind, preferLanguages, includeAdult }),
    vodSearch: (text, field, preferLanguages, includeAdult, perKind) => invoke("vod_search", { text, field, preferLanguages, includeAdult, perKind }),
    vodDetail: (id, keys) => invoke("vod_detail", { id, keys }),
    person: (name, tmdbId, keys) => invoke("person", { name, tmdbId, keys }),
    jellyfinLogin: (server, username, password) => invoke("jellyfin_login", { server, username, password }),
    recList: () => invoke("rec_list"),
    recSchedule: (req) => invoke("rec_schedule", { req }),
    recCancel: (id, deleteFile) => invoke("rec_cancel", { id, deleteFile }),
    recInfo: () => invoke("rec_info"),
    vodByTmdb: (ids) => invoke("vod_by_tmdb", { ids }),
    share: {
      start: (payload) => invoke("share_start", { payload }),
      status: () => invoke("share_status"),
      stop: () => invoke("share_stop"),
    },
    sysStats: () => invoke("sys_stats"),
    storageUsage: () => invoke("storage_usage"),
    cacheUsage: () =>
      invoke<{ sources: number; guides: number; metadata: number; updates: number }>("storage_usage").then((u) => ({ sources: u.sources, guides: u.guides, other: u.metadata + u.updates })),
    clearCache: () => invoke("clear_cache"),
    handoff: {
      start: (code, name, deviceId) => invoke("handoff_start", { code, name, deviceId }),
      stop: () => invoke("handoff_stop"),
      publish: (state) => invoke("handoff_publish", { state }),
      discover: (code, deviceId) => invoke("handoff_discover", { code, deviceId }),
    },
    handoffSend: (code, host, port, payload) => invoke("handoff_send", { code, host, port, payload }),
    handoffFetch: (code, host, port) => invoke("handoff_fetch", { code, host, port }),
    remote: {
      start: () => invoke("remote_start"),
      stop: () => invoke("remote_stop"),
      active: () => invoke("remote_active"),
      publish: (state) => invoke("remote_publish", { state }),
    },
    saveFile: (name, content) => invoke("save_file", { name, content }),
    cast: {
      discover: () => invoke("cast_discover"),
      start: (device, media) => invoke("cast_start", { device, media }),
      control: (action, position) => invoke("cast_control", { action, position }),
      stop: () => invoke("cast_stop"),
      status: () => invoke("cast_status"),
    },
    shareFetch: (address, code) => invoke("share_fetch", { address, code }),
    probeStream: (s, timeoutMs) => invoke("probe_stream", { url: s.url, userAgent: s.userAgent, referrer: s.referrer, timeoutMs }),
    play: (req) => invoke("play", { req }),
    openStream: (s) => invoke("open_stream", { url: s.url, userAgent: s.userAgent, referrer: s.referrer }),
    stop: () => invoke("stop_playback"),
  };
}
