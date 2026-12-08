/**
 * News written in this website's own /admin, shown on a plain website. No libraries. Typed text only ever
 * reaches the page as text (never as HTML), so an article cannot plant code.
 *
 * news-published.js is made at every deployment from content/insights (scripts/build-insights.js).
 * A page loads it, then news-config.js, then this file, and has either
 *   <div data-news-list></div>      the list of articles
 *   <div data-news-article></div>   one article, chosen by ?slug=
 * A list inside an element marked data-news-section stays hidden until there is something to show.
 * data-news-heading="h3" on the list makes card titles h3 (for a list under its own h2).
 */
(function (window) {
  "use strict";

  var BULLET = "• ";
  var SMALL_HEADING = "### ";
  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  var WORDS = {
    zh: { empty: "暂时还没有动态。", failed: "暂时无法加载，请稍后再试。", missing: "找不到这篇文章。", back: "返回列表", more: "阅读全文" },
    en: { empty: "No news yet.", failed: "The news could not be loaded. Please try again shortly.", missing: "This article could not be found.", back: "Back to all news", more: "Read more" },
  };

  function text(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function lines(value) {
    return Array.isArray(value) ? value.map(text).filter(Boolean) : [];
  }

  /** Neighbouring bullets become one list. */
  function toBlocks(source) {
    return source.reduce(function (blocks, line) {
      if (line.indexOf(BULLET) === 0) {
        var item = line.slice(BULLET.length);
        var last = blocks[blocks.length - 1];
        return last && last.type === "list"
          ? blocks.slice(0, -1).concat({ type: "list", items: last.items.concat(item) })
          : blocks.concat({ type: "list", items: [item] });
      }
      return line.indexOf(SMALL_HEADING) === 0
        ? blocks.concat({ type: "heading", text: line.slice(SMALL_HEADING.length) })
        : blocks.concat({ type: "paragraph", text: line });
    }, []);
  }

  function blocksOf(row) {
    var sections = Array.isArray(row.sections) ? row.sections : [];
    var standfirst = text(row.standfirst);
    var opening = standfirst ? [{ type: "paragraph", text: standfirst }] : [];
    if (!sections.length) return opening.concat(toBlocks(lines(row.body)));
    return sections.reduce(function (blocks, section) {
      var heading = text(section && section.heading);
      // Text typed before the first heading has none of its own.
      var title = heading ? [{ type: "title", text: heading }] : [];
      return blocks.concat(title, toBlocks(lines(section && section.paragraphs)));
    }, opening);
  }

  /** Only ordinary web addresses: anything else ("javascript:", "data:") is dropped. */
  function webAddress(value) {
    try {
      var address = new URL(text(value));
      return address.protocol === "https:" || address.protocol === "http:" ? address.href : null;
    } catch (error) {
      return null;
    }
  }

  /** A picture on this website ("/images/...") or an ordinary web address. Never "//elsewhere". */
  function pictureAddress(value) {
    var address = text(value);
    return /^\/(?![\/\\])/.test(address) ? address : webAddress(address);
  }

  function two(number) {
    return (number < 10 ? "0" : "") + number;
  }

  function dates(value, language) {
    var parts = text(value).split(/[.-]/).map(Number);
    var year = parts[0];
    var month = parts[1];
    var day = parts[2];
    if (!year || !MONTHS[month - 1] || !day) return { date: "", dateLabel: "" };
    return {
      date: year + "-" + two(month) + "-" + two(day),
      dateLabel: language === "zh" ? year + "年" + month + "月" + day + "日" : day + " " + MONTHS[month - 1] + " " + year,
    };
  }

  function toArticle(row, language) {
    var title = text(row.title);
    var excerpt = text(row.excerpt) || text(row.metaDescription);
    var when = dates(row.date, language);
    return {
      slug: text(row.slug),
      title: title,
      metaTitle: text(row.metaTitle) || title,
      metaDescription: text(row.metaDescription) || excerpt,
      excerpt: excerpt,
      category: text(row.category),
      date: when.date,
      dateLabel: when.dateLabel,
      image: pictureAddress(row.imageUrl),
      thumbnail: pictureAddress(row.imageSmall) || pictureAddress(row.imageUrl),
      blocks: blocksOf(row),
    };
  }

  /** The published list, newest first, as the deployment wrote it. */
  function createReader(rows, language) {
    var articles = (Array.isArray(rows) ? rows : [])
      .filter(Boolean)
      .map(function (row) { return toArticle(row, language); })
      .filter(function (article) { return article.slug && article.title; });
    return {
      list: function () { return articles; },
      find: function (slug) {
        return articles.filter(function (article) { return article.slug === slug; })[0] || null;
      },
    };
  }

  /* ---------- drawing ---------- */

  function element(tag, className, content) {
    var node = window.document.createElement(tag);
    if (className) node.className = className;
    if (content) node.textContent = content;
    return node;
  }

  function append(parent) {
    Array.prototype.slice.call(arguments, 1).forEach(function (child) {
      if (child) parent.appendChild(child);
    });
    return parent;
  }

  function photo(address, article, className, lazy) {
    if (!address) return null;
    var image = element("img", className);
    image.src = address;
    image.alt = article.title;
    if (lazy) image.loading = "lazy";
    return image;
  }

  function meta(article) {
    var line = element("p", "an-meta");
    if (article.category) append(line, element("span", "an-category", article.category));
    if (article.date) {
      var time = element("time", "an-date", article.dateLabel);
      time.dateTime = article.date;
      append(line, time);
    }
    return line;
  }

  function card(article, config, words, heading) {
    var link = element("a", "an-card");
    link.href = config.articlePath + encodeURIComponent(article.slug);
    var body = element("div", "an-card-body");
    append(
      body,
      meta(article),
      element(heading, "an-card-title", article.title),
      element("p", "an-card-excerpt", article.excerpt),
      element("span", "an-more", words.more),
    );
    return append(link, photo(article.thumbnail, article, "an-card-photo", true), body);
  }

  function blockNode(block) {
    if (block.type === "list") {
      return block.items.reduce(function (list, item) { return append(list, element("li", "", item)); }, element("ul", ""));
    }
    var tag = block.type === "title" ? "h2" : block.type === "heading" ? "h3" : "p";
    return element(tag, "", block.text);
  }

  function describe(article, config) {
    window.document.title = article.metaTitle + " | " + config.siteName;
    var tag = window.document.querySelector('meta[name="description"]');
    if (tag) tag.setAttribute("content", article.metaDescription);
  }

  function backLink(config, words) {
    var link = element("a", "an-back", words.back);
    link.href = config.listPath;
    return link;
  }

  function message(container, content) {
    container.textContent = "";
    append(container, element("p", "an-message", content));
  }

  function showList(container, config, words) {
    var section = container.closest("[data-news-section]");
    if (!Array.isArray(config.articles)) {
      if (!section) message(container, words.failed);
      return;
    }
    var found = createReader(config.articles, config.language).list();
    if (!found.length) {
      if (!section) message(container, words.empty);
      return;
    }
    if (section) section.hidden = false;
    var heading = container.getAttribute("data-news-heading") === "h3" ? "h3" : "h2";
    container.textContent = "";
    found.forEach(function (article) { append(container, card(article, config, words, heading)); });
  }

  function showArticle(container, config, words) {
    var slug = new URLSearchParams(window.location.search).get("slug") || "";

    function fail(content) {
      message(container, content);
      append(container, backLink(config, words));
    }

    if (!Array.isArray(config.articles)) {
      fail(words.failed);
      return;
    }
    var article = createReader(config.articles, config.language).find(slug);
    if (!article) {
      fail(words.missing);
      var robots = element("meta");
      robots.name = "robots";
      robots.content = "noindex";
      append(window.document.head, robots);
      return;
    }
    describe(article, config);
    var body = article.blocks.reduce(function (node, block) { return append(node, blockNode(block)); }, element("div", "an-body"));
    container.textContent = "";
    append(
      container,
      backLink(config, words),
      meta(article),
      element("h1", "an-title", article.title),
      photo(article.image, article, "an-photo", false),
      body,
    );
  }

  function start() {
    var config = window.ADMIN_NEWS_CONFIG;
    if (!config) return;
    var words = WORDS[config.language] || WORDS.en;
    Array.prototype.forEach.call(window.document.querySelectorAll("[data-news-list]"), function (container) {
      showList(container, config, words);
    });
    var article = window.document.querySelector("[data-news-article]");
    if (article) showArticle(article, config, words);
  }

  window.AdminNews = { toBlocks: toBlocks, toArticle: toArticle, createReader: createReader };

  if (window.document) {
    if (window.document.readyState === "loading") window.document.addEventListener("DOMContentLoaded", start);
    else start();
  }
})(window);
