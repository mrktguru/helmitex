// Фронтенд модуля «Аналитика». Подключение в другом проекте:
//   const api = createAnalyticsApi(свойЗапрос, '/analytics');  <AnalyticsApp api={api} />  (нужны react-router-dom, clsx, Tailwind с цветом brand)
export { default as AnalyticsApp } from './AnalyticsApp';
export { createAnalyticsApi } from './api';
export type { AnalyticsApi } from './api';
