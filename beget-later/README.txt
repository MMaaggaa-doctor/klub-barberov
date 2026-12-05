ПЕРЕЕЗД НА BEGET (делаем позже)

Сайт устроен так, что страницы не меняются, меняется только сервер:
  Netlify + Supabase  ->  Beget (PHP + MySQL)

1. В панели Beget создайте сайт и базу MySQL.
2. Загрузите в public_html содержимое папки public/ (index.html, admin.html, css, js, assets ...).
3. Из этой папки (beget-later) загрузите туда же: api.php и .htaccess.
4. Скопируйте config.php.example в config.php и впишите имя базы, пользователя и пароль.
5. В phpMyAdmin выполните database.sql.
6. В public_html/js/config.js замените  API_URL: '/api'  на  API_URL: '/api.php'.
7. Откройте /admin.html: на Beget админка с паролем. Первый, кто откроет страницу, задаёт почту и пароль (минимум 10 символов).
8. Замените YOUR-SITE.netlify.app на свой домен в index.html, materials*, sitemap.xml, robots.txt.
Данные из Supabase автоматически не переносятся: если нужны, экспортируйте таблицы в CSV (Supabase -> Table editor) и импортируйте в phpMyAdmin.
