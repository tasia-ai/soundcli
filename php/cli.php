<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
require_once __DIR__ . '/SoundCli.php';

try {
    $cmd = $argv[1] ?? '';
    $arg = $argv[2] ?? '';
    if (in_array($cmd, ['add', 'watch', 'unwatch', 'job', 'audio'], true) && $arg === '') {
        throw new InvalidArgumentException('Supply a link, job ID or track ID.');
    }
    $api = SoundCli::fromEnv();
    $result = match ($cmd) {
        'health' => $api->health(),
        'library' => $api->library($arg),
        'jobs' => $api->jobs(),
        'job' => $api->job($arg),
        'add' => $api->add($arg, $argv[3] ?? null),
        'watch' => $api->watch($arg, $argv[3] ?? null),
        'watches' => $api->watches(),
        'unwatch' => $api->unwatch($arg),
        'sync' => $api->sync(),
        'audio' => $api->audio($arg, STDOUT, $argv[3] ?? null),
        default => throw new InvalidArgumentException('Choose health, library, jobs, job, add, watch, watches, unwatch, sync or audio.'),
    };
    if ($cmd !== 'audio') {
        echo json_encode($result, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR), PHP_EOL;
    }
} catch (Throwable $e) {
    fwrite(STDERR, $e->getMessage() . PHP_EOL);
    exit(1);
}
