const { site, dictionaries, news } = JSON.parse(document.getElementById("page-data").textContent);
const requested = new URLSearchParams(location.search).get("lang");
const language = requested === "ko" || requested === "en"
  ? requested
  : navigator.language.toLowerCase().startsWith("ko") ? "ko" : "en";
const dictionary = dictionaries[language];

document.documentElement.lang = language;
for (const element of document.querySelectorAll("[data-text]")) {
  element.textContent = dictionary[element.dataset.text];
}
for (const element of document.querySelectorAll("[data-alt]")) {
  element.alt = dictionary[element.dataset.alt];
}
document.getElementById("intro").textContent = news.intro[language];
document.getElementById("download").href = site.download;
document.getElementById("repo").href = site.repo;
document.getElementById("version").textContent = news.version;
for (const line of news.news[language]) {
  const item = document.createElement("li");
  item.textContent = line;
  document.getElementById("news-list").append(item);
}
