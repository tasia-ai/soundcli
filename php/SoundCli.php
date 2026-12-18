<?php
declare(strict_types=1);

final class SoundCli
{
    private string $base;

    public function __construct(
        private string $key,
        string $base = 'http://127.0.0.1:8788'
    ) {
        if (!extension_loaded('curl')) {
            throw new RuntimeException('Enable the PHP curl extension.');
        }
        if (!preg_match('/^[!-~]{24,256}$/D', $key)) {
            throw new InvalidArgumentException('Missing or invalid SoundCLI API key.');
        }
        $this->base = rtrim($base, '/');
        $url = parse_url($this->base);
        if (!filter_var($this->base, FILTER_VALIDATE_URL) ||
            !in_array($url['scheme'] ?? '', ['https', 'http'], true) ||
            isset($url['user']) || isset($url['query']) || isset($url['fragment'])) {
            throw new InvalidArgumentException('Invalid SoundCLI base URL.');
        }
    }

    public static function fromEnv(): self
    {
        return new self(
            getenv('SOUNDCLI_API_KEY') ?: getenv('API_KEY') ?: '',
            getenv('SOUNDCLI_URL') ?: 'http://127.0.0.1:' . (getenv('SOUNDCLI_PORT') ?: '8788')
        );
    }

    public function health(): array { return $this->request('/health'); }
    public function jobs(): array { return $this->request('/v1/jobs'); }
    public function watches(): array { return $this->request('/v1/watch'); }
    public function sync(): array { return $this->request('/v1/sync', []); }

    public function job(string $id): array
    {
        if (!preg_match('/^[0-9a-f-]{36}$/iD', $id)) {
            throw new InvalidArgumentException('Expected a job UUID.');
        }
        return $this->request('/v1/jobs/' . $id);
    }

    public function library(string $q = '', int $limit = 100, int $offset = 0): array
    {
        return $this->request('/v1/library?' . http_build_query(compact('q', 'limit', 'offset')));
    }

    public function add(string|array $links, ?string $into = null, bool $all = false): array
    {
        return $this->submit('add', $links, $into, $all);
    }

    public function watch(string|array $links, ?string $into = null, bool $all = false): array
    {
        return $this->submit('watch', $links, $into, $all);
    }

    public function unwatch(string|array $links): array
    {
        return $this->request('/v1/unwatch', ['links' => array_values((array) $links)]);
    }

    private function submit(string $op, string|array $links, ?string $into, bool $all): array
    {
        $data = ['links' => array_values((array) $links), 'all' => $all];
        if ($into !== null) {
            $data['into'] = $into;
        }
        return $this->request('/v1/' . $op, $data);
    }

    /** Writes audio to an open binary stream. Range example: bytes=0-1023. */
    public function audio(string $id, $output, ?string $range = null): array
    {
        if (!is_resource($output) || get_resource_type($output) !== 'stream') {
            throw new InvalidArgumentException('Expected a writable stream.');
        }
        if ($range !== null && !preg_match('/^bytes=(?:[0-9]+-[0-9]*|-[0-9]+)$/D', $range)) {
            throw new InvalidArgumentException('Expected one byte range.');
        }
        return $this->request('/v1/audio?id=' . rawurlencode($id), null, $output, $range);
    }

    private function request(string $path, ?array $payload = null, $output = null, ?string $range = null): array
    {
        $ch = curl_init($this->base . $path);
        $headers = ['Authorization: Bearer ' . $this->key];
        if ($payload !== null) {
            $headers[] = 'Content-Type: application/json';
            curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode((object) $payload, JSON_THROW_ON_ERROR));
        }
        if ($range !== null) {
            $headers[] = 'Range: ' . $range;
        }
        $body = '';
        $meta = [];
        curl_setopt_array($ch, [
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_TIMEOUT => $output === null ? 45 : 0,
            CURLOPT_LOW_SPEED_LIMIT => 1,
            CURLOPT_LOW_SPEED_TIME => 60,
            CURLOPT_HEADERFUNCTION => static function ($ch, string $line) use (&$meta): int {
                if (preg_match('/^(content-type|content-length|content-range|accept-ranges):(.+)$/i', trim($line), $m)) {
                    $meta[strtolower($m[1])] = trim($m[2]);
                }
                return strlen($line);
            },
            CURLOPT_WRITEFUNCTION => static function ($ch, string $chunk) use (&$body, $output): int {
                if ($output !== null && in_array(curl_getinfo($ch, CURLINFO_RESPONSE_CODE), [200, 206], true)) {
                    return (int) fwrite($output, $chunk);
                }
                $body .= $chunk;
                return strlen($chunk);
            },
        ]);
        if (curl_exec($ch) === false) {
            throw new RuntimeException('SoundCLI transport failure: ' . curl_error($ch));
        }
        $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        if ($status < 200 || $status >= 300) {
            $message = json_decode($body, true)['error'] ?? 'Unexpected response';
            throw new RuntimeException("SoundCLI HTTP $status: $message", $status);
        }
        if ($output !== null) {
            return ['status' => $status] + $meta;
        }
        return json_decode($body, true, 512, JSON_THROW_ON_ERROR);
    }
}
