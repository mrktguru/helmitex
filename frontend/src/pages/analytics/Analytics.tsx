// Страница портала: модуль «Аналитика» с запросами портала (авторизация, обновление токена)
import { AnalyticsApp, createAnalyticsApi } from '../../modules/analytics';
import { request } from '../../api/client';

const api = createAnalyticsApi(request, '/analytics');

export default function Analytics() {
  return <AnalyticsApp api={api} />;
}
