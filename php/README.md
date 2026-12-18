# PHP client for SoundCLI

Requires PHP 8.0+ with ext-curl. No Composer packages needed. Run PHP on the host or in your own PHP app. The API container runs Node.js.

## Quick start

Start the [API with Docker Compose](../soundcli-api/README.md#run-with-docker-compose). From the repository root, load the generated key into the current shell. Compose reads .env automatically. PHP does not.

```bash
export SOUNDCLI_API_KEY="$(sed -n 's/^API_KEY=//p' .env)"
export SOUNDCLI_PORT="$(sed -n 's/^SOUNDCLI_PORT=//p' .env)"
php php/cli.php health
php php/cli.php library
php php/cli.php library "DJ Set"
php php/cli.php jobs
php php/cli.php watches
```

Health is public. Use library to check authentication. For a PHP container on the same Compose network set SOUNDCLI_URL=http://api:8788. For a remote server use a trusted HTTPS endpoint. SOUNDCLI_URL overrides the local default http://127.0.0.1:8788 and SOUNDCLI_PORT. SOUNDCLI_API_KEY takes priority over API_KEY. Set these in your PHP-FPM pool or application secrets for web requests. Keep the key and .env outside the web root and never accept a base URL from a visitor.

## PHP application

Example in the repository root, with the environment configured as above.

```php
<?php
require_once __DIR__ . '/php/SoundCli.php';

$api = SoundCli::fromEnv();
try {
    $page = $api->library(q: 'DJ', limit: 20, offset: 0);
    foreach ($page['items'] as $track) {
        echo htmlspecialchars($track['title'] ?? $track['id'], ENT_QUOTES, 'UTF-8'), "<br>\n";
    }
} catch (RuntimeException $e) {
    // HTTP errors use the status as the exception code. Transport failures use 0.
    error_log($e->getMessage());
    http_response_code(502);
}
```

For direct configuration use `new SoundCli($key, $baseUrl)`. The client returns associative arrays. Submit a permitted link once and store the returned job ID. Poll separately.

```php
$job = $api->add($link, into: 'DJ Set');
$status = $api->job($job['id']);
```

add and watch accept a URL or an array of 1–20 URLs, an optional collection name and an optional all flag for whole profiles. Use `$api->watch($link)` to record the current playlist, `$api->sync()` to fetch new entries, and `$api->unwatch($link)` to stop watching. See [job states and API limits](../soundcli-api/README.md#routes).

## CLI examples

Replace sample links and IDs. Audio streams binary data to stdout. Use the original track extension and redirect to a new file.

```bash
php php/cli.php add 'https://soundcloud.com/artist/track' 'DJ Set'
php php/cli.php job 'REPLACE_WITH_JOB_UUID'
php php/cli.php watch 'https://soundcloud.com/artist/sets/playlist'
php php/cli.php sync
php php/cli.php unwatch 'https://soundcloud.com/artist/sets/playlist'
php php/cli.php audio 'local:Test.mp3' > sample.mp3
php php/cli.php audio 'local:Test.mp3' 'bytes=0-1023' > first-kib.bin
```

In PHP, `$meta = $api->audio($trackId, $writableStream, 'bytes=0-1023')` writes to an open binary stream and returns the status and selected audio headers. Omit the range for a whole file. Close the stream yourself and discard partial output on transfer failure.
