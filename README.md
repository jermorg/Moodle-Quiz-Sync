<div align="center">
  <img src="icons/icon128.png" alt="Moodle Quiz Sync Logo" width="96" height="96">
  <h1>Moodle Quiz Sync</h1>
  <p>
    <b>Розширення для Moodle, яке автоматично збирає перевірені відповіді у спільну базу та підсвічує підказки під час проходження тестів.</b>
  </p>

  <p>
    <a href="https://addons.mozilla.org/uk/firefox/addon/moodle-quiz-sync/" target="_blank">
      <img src="https://img.shields.io/amo/v/moodle-quiz-sync?label=Firefox%20Add-ons&color=FF7139&style=for-the-badge&logo=firefoxbrowser&logoColor=white" alt="Firefox Add-on">
    </a>
    <a href="https://chromewebstore.google.com/detail/pacodbifnnjpgdhlnlmpjmebcdfkfmej" target="_blank">
      <img src="https://img.shields.io/chrome-web-store/v/pacodbifnnjpgdhlnlmpjmebcdfkfmej?label=Chrome%20Web%20Store&color=0381fe&style=for-the-badge&logo=googlechrome&logoColor=white" alt="Chrome Web Store">
    </a>
    <a href="https://github.com/jermorg/Moodle-Quiz-Sync/tree/server" target="_blank">
      <img src="https://img.shields.io/badge/Self--Hosted-Docker%20%2F%20Node.js-2496ed?style=for-the-badge&logo=docker&logoColor=white" alt="Server Branch">
    </a>
  </p>
</div>

## 💡 Як це працює

Вам не потрібно нічого копіювати чи пересилати одногрупникам вручну — усе працює у фоні за принципом спільної бази знань:

```mermaid
flowchart LR
    A[Хтось завершив тест] -->|Автозбір| B[(Спільний сервер)]
    B -->|Синхронізація| C[Ви відкриваєте тест]
    C -->|Підказки| D[Підсвітка відповідей]
```

<div align="center">
<table>
<tr>
<td align="center" width="50%">
<img src="https://addons.mozilla.org/user-media/previews/full/460/460775.png?modified=1795994218" alt="Підключення до сервера" width="320">

<sub><b>Швидке підключення до сервера</b></sub>
</td>
<td align="center" width="50%">
<img src="https://addons.mozilla.org/user-media/previews/full/460/460774.png?modified=1795994218" alt="Статистика бази" width="320">

<sub><b>Стан синхронізації та статистика бази</b></sub>
</td>
</tr>
<tr>
<td align="center" width="50%">
<img src="https://addons.mozilla.org/user-media/previews/full/465/465184.png?modified=1795994222" alt="Каталог курсів і тестів" width="320">

<sub><b>Каталог курсів із прогресом проходження</b></sub>
</td>
<td align="center" width="50%">
<img src="https://addons.mozilla.org/user-media/previews/full/460/460773.png?modified=1795994218" alt="Налаштування" width="320">

<sub><b>Гнучкі налаштування та керування підказками</b></sub>
</td>
</tr>
</table>
</div>

## 🚀 Встановлення

### Firefox (ПК та Android):

[- Встановити з Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/moodle-quiz-sync/)

### Chrome, Edge, Brave та інші Chromium-браузери

1. Завантажте архів з останньою версією зі сторінки GitHub Releases.
2. Розпакуйте архів у постійну папку (не видаляйте її після встановлення — браузер працює з неї).
3. Відкрийте сторінку розширень (chrome://extensions/ або edge://extensions/) та увімкніть «Режим розробника».
4. Натисніть «Завантажити розпаковане» (Load unpacked) і виберіть розпаковану папку (де лежить файл manifest.json).

### Підключення до бази

Після встановлення натисніть на іконку розширення, введіть Адресу сервера та Секретний токен (отримайте їх у адміністратора вашої групи) і натисніть «Підключити».

## 🖥️ Розгортання власного сервера

Хочете підняти власний сервер синхронізації для своєї групи чи потоку? Код бекенду та інструкція із запуску через Docker або Node.js знаходяться у гілці server:

[Перейти до документації сервера](https://github.com/jermorg/Moodle-Quiz-Sync/tree/server)
