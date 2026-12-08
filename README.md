# DOU-test 2.0

Новая версия платформы контроля знаний в отдельном репозитории: https://github.com/nijat-bayramov-oss/nijat-bayramov-oss-DOU-test-v2.

Разработка изолирована от DOU-test и dou-test-modern. Production deployment и существующие Firebase данные не подключены и не меняются.

## Документация

- Техническое задание v2: docs/TECHNICAL_SPEC_V2_RU.md
- План реализации и rollout: docs/IMPLEMENTATION_PLAN_V2_RU.md
- Настройка Firebase staging: docs/STAGING_SETUP_RU.md

## Стек

Vite + TypeScript, Firebase Authentication, Cloud Firestore и callable Cloud Functions. Все роли и операции с данными проверяются сервером; клиентские Firestore Rules закрыты по умолчанию. Excel импортирует профили, но не создаёт пароли или Auth-аккаунты.

## Статус

Функциональный код и документация находятся в черновых, несмёрженных PR. Firebase staging не настроен в этом репозитории; сборка, тесты и Emulator Suite не запускались. Не публикуйте этот код на production URL. Перед пилотом выполните обязательные шаги из плана реализации.

Локальная настройка описана в docs/STAGING_SETUP_RU.md; конфигурацию Firebase храните в локальном .env.local и не коммитьте её.
