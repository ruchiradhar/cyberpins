const state = {
  incidents: [],
  countries: [],
  world: null,
  coverage: {},
  mapScope: "Global",
  mapView: [0, 0, 1200, 600],
  archiveDays: 90,
  continent: "All",
  country: null,
  query: "",
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const escapeHtml = (value = "") => String(value).replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[character]));
const normalizeSearch = (value = "") => String(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
const formatDate = (date) => new Intl.DateTimeFormat("en", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(date));
const cutoffDate = (days) => new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);

async function loadJson(path, optional = false) {
  const response = await fetch(path);
  if (!response.ok) {
    if (optional) return null;
    throw new Error(`${path}: ${response.status}`);
  }
  return response.json();
}

async function init() {
  try {
    const [compiled, countries, coverage, world] = await Promise.all([
      loadJson("data/incidents-all.json"),
      loadJson("data/countries.json"),
      loadJson("data/coverage-week.json", true),
      loadJson("data/world.geojson"),
    ]);
    state.incidents = compiled.incidents;
    state.countries = countries;
    state.coverage = coverage?.coverage || {};
    state.world = world;
    $("#last-updated").textContent = compiled.updated_at ? `Updated ${formatDate(compiled.updated_at)}` : "Awaiting first update";
    initMap();
    bind();
    render();
  } catch (error) {
    console.error(error);
    document.body.innerHTML = '<main class="empty"><h2>Data unavailable</h2><p>Run this site through a local web server.</p></main>';
  }
}

function project(lon, lat) {
  const lambda = lon * Math.PI / 180;
  const phi = Math.asin(Math.sqrt(3) / 2 * Math.sin(lat * Math.PI / 180));
  const phi2 = phi * phi;
  const phi6 = phi2 * phi2 * phi2;
  const denominator = Math.sqrt(3) / 2 * (1.340264 + 3 * -0.081106 * phi2 + phi6 * (7 * 0.000893 + 9 * 0.003796 * phi2));
  const x = lambda * Math.cos(phi) / denominator;
  const y = phi * (1.340264 + -0.081106 * phi2 + phi6 * (0.000893 + 0.003796 * phi2));
  return [600 + x * 198, 300 - y * 198];
}

function ringPath(ring, projector = project) {
  return ring.map(([lon, lat], index) => {
    const [x, y] = projector(lon, lat);
    return `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join("") + "Z";
}

function geometryPath(geometry, projector = project) {
  if (geometry.type === "Polygon") return geometry.coordinates.map((ring) => ringPath(ring, projector)).join("");
  if (geometry.type === "MultiPolygon") return geometry.coordinates.flatMap((polygon) => polygon.map((ring) => ringPath(ring, projector))).join("");
  return "";
}

function projectExpandedEurope(lon, lat) {
  const [x, y] = project(lon, lat);
  if (lon < -30 || lon > 45 || lat < 30 || lat > 82) return [x, y];
  const [centerX, centerY] = project(15, 52);
  const scale = 1.65;
  return [centerX + (x - centerX) * scale, centerY + (y - centerY) * scale - 5];
}

function initMap() {
  const lines = [];
  for (let lat = -60; lat <= 60; lat += 30) lines.push(Array.from({ length: 73 }, (_, index) => [-180 + index * 5, lat]));
  for (let lon = -150; lon <= 150; lon += 30) lines.push(Array.from({ length: 29 }, (_, index) => [lon, -70 + index * 5]));
  $("#map-graticule").innerHTML = lines.map((line) => `<path d="${line.map(([lon, lat], index) => { const [x, y] = project(lon, lat); return `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`; }).join("")}"/>`).join("");
  const isExpandedEurope = (feature) => feature.properties.CONTINENT === "Europe" && feature.properties.ISO_A2 !== "RU";
  const restOfWorld = state.world.features.filter((feature) => !isExpandedEurope(feature));
  const europe = state.world.features.filter(isExpandedEurope);
  $("#map-countries").innerHTML = `<g class="world-countries">${restOfWorld.map((feature) => `<path d="${geometryPath(feature.geometry)}"/>`).join("")}</g><g class="expanded-europe">${europe.map((feature) => `<path d="${geometryPath(feature.geometry, projectExpandedEurope)}"/>`).join("")}</g>`;
  $("#incident-map").addEventListener("click", () => { $("#map-popup").hidden = true; });
}

function bind() {
  $("#search").addEventListener("input", (event) => {
    state.query = normalizeSearch(event.target.value);
    if (state.query) {
      state.continent = "All";
      state.country = null;
      renderTabs();
    }
    renderArchive();
  });
  $("#about-button").addEventListener("click", () => $("#about-dialog").showModal());
  $("#close-dialog").addEventListener("click", () => $("#about-dialog").close());
  $$('[data-archive-days]').forEach((button) => button.addEventListener("click", () => {
    state.archiveDays = Number(button.dataset.archiveDays);
    $$('[data-archive-days]').forEach((item) => item.classList.toggle("active", item === button));
    renderArchive();
  }));
}

const mapScopes = ["Global", "North America", "South America", "Europe", "Africa", "Asia", "Oceania"];

function countryMapPoint(country, scope = state.mapScope) {
  if (scope === "Europe" && country.code === "RU") return projectExpandedEurope(35, 55);
  if (country.continent === "Europe" && country.code !== "RU") return projectExpandedEurope(country.lon, country.lat);
  return project(country.lon, country.lat);
}

function mapViewFor(scope) {
  if (scope === "Global") return [0, 0, 1200, 600];
  const points = state.countries.filter((country) => country.continent === scope).map((country) => countryMapPoint(country, scope));
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
  const left = Math.max(0, Math.min(...xs) - 65), top = Math.max(0, Math.min(...ys) - 55);
  const right = Math.min(1200, Math.max(...xs) + 65), bottom = Math.min(600, Math.max(...ys) + 55);
  return [left, top, right - left, bottom - top];
}

function renderMapTabs() {
  $("#map-tabs").innerHTML = mapScopes.map((scope) => `<button class="${scope === state.mapScope ? "active" : ""}" data-map-scope="${escapeHtml(scope)}">${escapeHtml(scope)}</button>`).join("");
  $$('[data-map-scope]').forEach((button) => button.addEventListener("click", () => {
    state.mapScope = button.dataset.mapScope;
    state.mapView = [0, 0, 1200, 600];
    $("#map-mode").textContent = state.mapScope === "Global" ? "All countries · number = reports" : `All ${state.mapScope} countries · number = reports`;
    $("#map-popup").hidden = true;
    renderMapTabs();
    renderMap();
    renderMetrics();
  }));
}

function normalizedReportTitle(incident) {
  return String(incident.title || "").trim().replace(/\s+/g, " ").toLowerCase();
}

function cleanReportAssociations(reports) {
  const cleaned = [];
  const seenUrls = new Set();
  const seenTitles = new Set();
  reports.forEach((incident) => {
    const country = incident.country_code || "";
    const url = incident.source_url || incident.id || "";
    const title = normalizedReportTitle(incident);
    const urlKey = `${country}\u0000${url}`;
    const titleKey = title ? `${country}\u0000${title}` : "";
    if (seenUrls.has(urlKey) || (titleKey && seenTitles.has(titleKey))) return;
    seenUrls.add(urlKey);
    if (titleKey) seenTitles.add(titleKey);
    cleaned.push(incident);
  });
  return cleaned;
}

function reportsThisWeek() {
  return reportsWithin(7);
}

function reportsForArchive() {
  return reportsWithin(state.archiveDays);
}

function reportsWithin(days) {
  const cutoff = cutoffDate(days);
  return cleanReportAssociations(state.incidents.filter((incident) => String(incident.date || "") >= cutoff));
}

function uniqueReports(reports) {
  const unique = [];
  const seenUrls = new Set();
  const seenTitles = new Set();
  reports.forEach((incident) => {
    const url = incident.source_url || incident.id || "";
    const title = normalizedReportTitle(incident);
    if (seenUrls.has(url) || (title && seenTitles.has(title))) return;
    seenUrls.add(url);
    if (title) seenTitles.add(title);
    unique.push(incident);
  });
  return unique;
}

function reportsForMap() {
  const reports = reportsThisWeek();
  if (state.mapScope === "Global") return reports;
  const codes = new Set(state.countries.filter((country) => country.continent === state.mapScope).map((country) => country.code));
  return reports.filter((incident) => codes.has(incident.country_code));
}

function render() {
  renderMapTabs();
  renderTabs();
  renderMap();
  renderMetrics();
  renderArchive();
  const scanned = Object.keys(state.coverage).length;
  $("#coverage-text").textContent = scanned ? `${scanned} / ${state.countries.length} countries scanned` : `${state.countries.length} monitored countries`;
}

function renderMetrics() {
  const associations = reportsForMap();
  $("#metric-total").textContent = uniqueReports(associations).length;
  $("#metric-countries").textContent = new Set(associations.map((incident) => incident.country_code)).size;
}

function popupHtml(country, reports) {
  const links = reports.map((incident) => `
    <li>
      <a href="${escapeHtml(incident.source_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(incident.title || incident.display_label)}</a>
      <time>${escapeHtml(formatDate(incident.date))} · ${escapeHtml(incident.source_name)}</time>
    </li>`).join("");
  return `<div class="popup-heading"><b>${escapeHtml(country.name)}</b><span>${reports.length} this week</span></div><ul class="popup-incidents">${links}</ul><button type="button" data-map-country="${escapeHtml(country.code)}">Open country archive →</button>`;
}

function renderMap() {
  const pins = $("#map-pins");
  const detail = $("#map-detail");
  pins.innerHTML = "";
  detail.innerHTML = "";
  const grouped = reportsForMap().reduce((result, incident) => {
    (result[incident.country_code] ??= []).push(incident);
    return result;
  }, {});
  const affectedCountries = Object.entries(grouped).filter(([code]) => {
    if (state.mapScope === "Global") return true;
    return state.countries.find((country) => country.code === code)?.continent === state.mapScope;
  }).sort(([, left], [, right]) => right.length - left.length);
  const detailTransform = state.mapScope === "Global" ? null : renderContinentDetail(state.mapScope);
  affectedCountries.forEach(([code, reports]) => {
    const country = state.countries.find((item) => item.code === code);
    if (!country) return;
    reports.sort((a, b) => new Date(b.date) - new Date(a.date));
    const radius = state.mapScope === "Global" ? Math.min(15, 7 + Math.log2(reports.length) * 2) : Math.min(8, 4 + Math.log2(reports.length));
    const basePoint = countryMapPoint(country);
    const [x, y] = detailTransform ? detailTransform(basePoint) : basePoint;
    addAtlasPin(pins, country, reports, x, y, radius);
  });
}

function renderContinentDetail(scope) {
  const [viewX, viewY, viewWidth, viewHeight] = mapViewFor(scope);
  const panel = { x: 145, y: 88, width: 910, height: 430 };
  const scale = Math.min(panel.width / viewWidth, panel.height / viewHeight);
  const offsetX = panel.x + (panel.width - viewWidth * scale) / 2 - viewX * scale;
  const offsetY = panel.y + (panel.height - viewHeight * scale) / 2 - viewY * scale;
  const transformPoint = ([x, y]) => [offsetX + x * scale, offsetY + y * scale];
  const transformProjection = (projector) => (lon, lat) => transformPoint(projector(lon, lat));
  const shapes = state.world.features.map((feature) => {
    const expanded = scope === "Europe" && feature.properties.CONTINENT === "Europe" && feature.properties.ISO_A2 !== "RU";
    return `<path d="${geometryPath(feature.geometry, transformProjection(expanded ? projectExpandedEurope : project))}"/>`;
  }).join("");
  $("#map-detail").innerHTML = `<rect class="detail-shadow" x="106" y="40" width="988" height="520" rx="5"/><rect class="detail-frame" x="120" y="54" width="960" height="492" rx="4"/><text class="detail-title" x="145" y="77">${escapeHtml(scope.toUpperCase())} · ALL WEEKLY REPORTS</text><g class="detail-countries" clip-path="url(#continent-detail-clip)">${shapes}</g>`;
  return transformPoint;
}

function addAtlasPin(container, country, reports, x, y, radius) {
    const pin = document.createElementNS("http://www.w3.org/2000/svg", "g");
    pin.setAttribute("class", "atlas-pin");
    pin.setAttribute("transform", `translate(${x} ${y})`);
    pin.setAttribute("tabindex", "0");
    pin.setAttribute("role", "button");
    pin.setAttribute("aria-label", `${country.name}: ${reports.length} reports`);
    pin.innerHTML = `<circle class="pin-halo" r="${radius + 7}"/><path d="M0,${radius + 9} C-${radius * .35},${radius * .6} -${radius},${radius * .3} -${radius},0 A${radius},${radius} 0 1,1 ${radius},0 C${radius},${radius * .3} ${radius * .35},${radius * .6} 0,${radius + 9}Z"/><circle r="${radius - 3}"/><text y="3">${reports.length}</text>`;
    const open = (event) => { event.stopPropagation(); showMapPopup(country, reports, x, y); };
    pin.addEventListener("click", open);
    pin.addEventListener("keydown", (event) => { if (["Enter", " "].includes(event.key)) open(event); });
    container.appendChild(pin);
}

function showMapPopup(country, reports, x, y) {
  const popup = $("#map-popup");
  popup.innerHTML = popupHtml(country, reports);
  popup.hidden = false;
  const svg = $("#incident-map");
  const box = svg.getBoundingClientRect();
  const [viewX, viewY, viewWidth, viewHeight] = state.mapView;
  const screenX = (x - viewX) / viewWidth * box.width;
  const screenY = (y - viewY) / viewHeight * box.height;
  popup.style.left = `${Math.max(10, Math.min(box.width - 350, screenX + 14))}px`;
  popup.style.top = `${Math.max(10, Math.min(box.height - 330, screenY - 30))}px`;
  popup.querySelector(`[data-map-country="${country.code}"]`)?.addEventListener("click", () => selectCountry(country.code));
}

function selectCountry(code) {
  const country = state.countries.find((item) => item.code === code);
  if (!country) return;
  state.continent = country.continent;
  state.country = code;
  renderTabs();
  renderArchive();
  $("#map-popup").hidden = true;
  $("#explore").scrollIntoView({ behavior: "smooth" });
}

function renderTabs() {
  const tabs = ["All", ...new Set(state.countries.map((country) => country.continent))];
  $("#continent-tabs").innerHTML = tabs.map((tab) => `<button class="${tab === state.continent ? "active" : ""}" data-tab="${escapeHtml(tab)}">${escapeHtml(tab)}</button>`).join("");
  $$('[data-tab]').forEach((button) => button.addEventListener("click", () => {
    state.continent = button.dataset.tab;
    state.country = null;
    renderTabs();
    renderArchive();
  }));
}

function renderArchive() {
  const archiveReports = reportsForArchive();
  let countries = state.countries.filter((country) => state.continent === "All" || country.continent === state.continent);
  if (state.query) countries = countries.filter((country) => [country.name, country.official_name, country.code, ...(country.tlds || [])].some((value) => normalizeSearch(value).includes(state.query)));
  countries.sort((a, b) => a.name.localeCompare(b.name));
  if (!state.country || !countries.some((country) => country.code === state.country)) state.country = countries[0]?.code;
  $("#country-count").textContent = countries.length;
  $("#country-list").innerHTML = countries.map((country) => {
    const count = archiveReports.filter((incident) => incident.country_code === country.code).length;
    return `<button class="country-button ${country.code === state.country ? "active" : ""}" data-country="${country.code}"><b>${escapeHtml(country.name)}</b><span>${count} ${count === 1 ? "report" : "reports"}</span></button>`;
  }).join("") || '<div class="empty">No matches</div>';
  $$('[data-country]').forEach((button) => button.addEventListener("click", () => { state.country = button.dataset.country; renderArchive(); }));
  renderIncidents(archiveReports);
}

function renderIncidents(archiveReports) {
  const country = state.countries.find((item) => item.code === state.country);
  if (!country) {
    $("#country-header").innerHTML = "";
    $("#incident-list").innerHTML = "";
    return;
  }
  const items = archiveReports
    .filter((incident) => incident.country_code === country.code)
    .sort((a, b) => new Date(b.date) - new Date(a.date));
  const periodLabel = state.archiveDays === 7 ? "last 7 days" : state.archiveDays === 30 ? "last 30 days" : "last 3 months";
  $("#country-header").innerHTML = `<div><h3>${escapeHtml(country.name)}</h3><p>${escapeHtml(country.continent)} · ${periodLabel}</p></div><span class="eyebrow">${items.length} REPORT${items.length === 1 ? "" : "S"}</span>`;
  $("#incident-list").innerHTML = items.length ? items.map((incident) => `<article class="incident-card"><time>${escapeHtml(formatDate(incident.date))}</time><div><h4>${escapeHtml(incident.title || incident.display_label)}</h4><p>${escapeHtml(incident.category)} · Headline and link discovered via ${escapeHtml(incident.discovered_via)}</p></div><a href="${escapeHtml(incident.source_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(incident.source_name)} ↗</a></article>`).join("") : `<div class="empty"><h3>No reports found</h3><p>No public reports are indexed for this country in the ${periodLabel}.</p></div>`;
}

init();
