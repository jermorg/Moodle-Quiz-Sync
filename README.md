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
<img src="https://addons.mozilla.org/user-media/previews/full/468/468023.png?modified=1796252729" alt="Підключення до сервера" width="320">

<sub><b>Швидке підключення до сервера</b></sub>
</td>
<td align="center" width="50%">
<img src="https://addons.mozilla.org/user-media/previews/full/468/468020.png?modified=1796252729" alt="Статистика бази" width="320">

<sub><b>Стан синхронізації та статистика бази</b></sub>
</td>
</tr>
<tr>
<td align="center" width="50%">
<img src="https://addons.mozilla.org/user-media/previews/full/468/468021.png?modified=1796252729" alt="Каталог курсів і тестів" width="320">

<sub><b>Каталог курсів із прогресом проходження</b></sub>
</td>
<td align="center" width="50%">
<img src="https://addons.mozilla.org/user-media/previews/full/468/468022.png?modified=1796252729" alt="Налаштування" width="320">

<sub><b>Гнучкі налаштування та керування підказками</b></sub>
</td>
</tr>
</table>
</div>

## 🚀 Встановлення

<div align="center">
<table>
  <tr>
    <td align="center">
      <b>Chrome, Edge, Brave</b><br>
      <a href="https://chromewebstore.google.com/detail/pacodbifnnjpgdhlnlmpjmebcdfkfmej">Встановити з Chrome Web Store</a>
    </td>
    <td align="center">
      <b>Firefox (ПК та Android)</b><br>
      <a href="https://addons.mozilla.org/uk/firefox/addon/moodle-quiz-sync/">Встановити з Firefox Add-ons</a>
    </td>
  </tr>
</table>
</div>

### Підключення до бази

Після встановлення натисніть на іконку розширення, введіть **Адресу сервера** та **Секретний токен** (отримайте їх у адміністратора вашої групи) і натисніть «Підключити».

## 🖥️ Розгортання власного сервера

Хочете підняти власний сервер синхронізації для своєї групи чи потоку? Код бекенду та інструкція із запуску через Docker або Node.js знаходяться у гілці server:

[Перейти до документації сервера](https://github.com/jermorg/Moodle-Quiz-Sync/tree/server)
