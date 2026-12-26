<div align="center">

# Збирайка

**Збори коштів, у яких видно, куди пішла кожна гривня**

Дах у під'їзді, кава в офісі, ремонт спільного авто чи похід у кіно на компанію.

[**Відкрити застосунок →**](https://nazbyraimo.web.app)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![React](https://img.shields.io/badge/React-PWA-61dafb?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white)
![Firebase](https://img.shields.io/badge/Firebase-ffca28?logo=firebase&logoColor=black)

</div>

<table>
  <tr>
    <th width="25%">Сторінка збору</th>
    <th width="25%">Темна тема</th>
    <th width="25%">Хто здав по місяцях</th>
    <th width="25%">Баланс у товаристві</th>
  </tr>
  <tr valign="top">
    <td><img src="docs/screenshots/fundraiser-light.png" alt="Публічна сторінка збору"></td>
    <td><img src="docs/screenshots/fundraiser-dark.png" alt="Сторінка збору в темній темі"></td>
    <td><img src="docs/screenshots/periods.png" alt="Таблиця внесків за періодами"></td>
    <td><img src="docs/screenshots/balance.png" alt="Борги й покупки в товаристві"></td>
  </tr>
</table>

<sub>На знімках вигадані демонстраційні дані.</sub>

Платформа веде лише облік: гроші через неї не проходять.

## Можливості

**Збори**
- Ціль і дедлайн або без них, режими покриття витрат, зокрема із запасом під плани
- Періодичні збори з таблицею «людина × період» і прогнозом
- Готівка, безготівка та банки monobank з автоматичним опитуванням
- Витрати, плани витрат і повний журнал змін
- Колекції зборів і внесок однієї людини одразу на кілька зборів

**Прозорість і приватність**
- Для кожного розділу окремо: бачать усі, лише учасники чи ніхто
- Чек із кодом-підтвердженням, за яким платник стає учасником збору
- Приховане фізично відсутнє в документі, який отримує читач, а не просто сховане в інтерфейсі

**Товариства**
- Вступ за QR-кодом чи запрошенням
- Спільні покупки, борги з автоматичним взаємозаліком, повернення за QR
- Голосування «хто бере участь» і збір одним кліком на тих, хто погодився

**Решта**
- PWA, mobile first, світла й темна тема
- Віджет для вбудовування на інші сайти
- Сповіщення в Telegram-групи
- Адмінка: скарги, блокування, статистика

## Як це влаштовано

```
shared/     доменна логіка без залежностей від Firebase
functions/  Cloud Functions: єдине місце, де змінюються дані
web/        PWA на React + Vite
```

Клієнти тільки читають (виняток: власний профіль), усі інші зміни йдуть через функції. Гроші зберігаються цілими копійками. Публічна сторінка збору коштує одне читання Firestore.

Докладніше: [архітектура](docs/ARCHITECTURE.md), [ідеї та рішення](IDEAS.md).

## Локальний запуск

Потрібні Node 22 і Java 21 (для емуляторів Firebase).

```bash
npm ci
cp web/.env.example web/.env.local
printf 'TOKEN_ENC_KEY=%s\n' "$(openssl rand -base64 32)" > functions/.secret.local
npm run emulators     # Auth, Firestore, Functions, Hosting
npm run dev:web       # окремий термінал: http://localhost:5173
```

## Перевірки

| Команда | Що робить |
| --- | --- |
| `npm run typecheck` | типи в усіх пакетах |
| `npm test` | модульні тести |
| `npm run test:rules` | правила Firestore і сервісна логіка на емуляторі |
| `npm run smoke` | наскрізна перевірка по HTTP |
| `npm run shots` | сценарій у Chromium зі знімками екранів |

## Власний екземпляр

1. Створіть Firebase-проєкт за [інструкцією](docs/FIREBASE_SETUP.md).
2. Замініть значення в `.firebaserc`, `web/deploy.env` і `functions/.env.nazbyraimo` (файл названо за ID проєкту) на свої.
3. Увімкніть App Check і задайте бюджет витрат.
4. Деплойте за [регламентом](docs/DEPLOY.md).

## Безпека

Секретів у репозиторії немає. Токени monobank і Telegram зберігаються лише на сервері, зашифрованими. Знайшли вразливість? Повідомте приватно через вкладку **Security → Report a vulnerability**, а не в issues.

## Ліцензія

[MIT](LICENSE)
