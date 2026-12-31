"""Use a disposable bare remote to check same-name refs and ignored files."""
import json
import os
from pathlib import Path
import subprocess as sp
import tempfile

worker = Path(__file__).resolve().parents[1] / 'core/target/release/graph'
env = dict(os.environ, GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL='/dev/null',
           GITILLA_TEST_FILES='1', GIT_TERMINAL_PROMPT='0')


def git(repo, *args):
    return sp.check_output(['git', '-C', repo, '-c', 'user.name=Test',
                            '-c', 'user.email=qa@example.invalid', *args],
                           text=True, env=env).strip()


with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    remote, a, b = root / 'remote.git', root / 'a', root / 'b'
    git(root, 'init', '-q', '--bare', '-b', 'main', remote)
    for repo in (a, b):
        git(root, 'init', '-q', '-b', 'main', repo)
        git(repo, 'remote', 'add', 'origin', remote.as_uri())

    def call(repo, op, fail=False, **options):
        request = dict(op=op, branch='main', remote='origin', url=remote.as_uri(), **options)
        reply = json.loads(sp.check_output([worker, repo, 'workspace', root], env=env,
                                           input=json.dumps(request).encode()))
        if fail:
            assert 'merge.error.ignoredFiles' in reply.get('error', ''), (op, reply)
        else:
            assert 'error' not in reply, (op, reply)
        return reply.get('data')

    git(a, 'commit', '-qm', 'seed', '--allow-empty')
    first = git(a, 'rev-parse', 'HEAD')
    git(a, 'tag', 'main')
    assert call(a, 'open')['branch'] == 'main'
    assert call(a, 'sync_info')['branch'] == 'main'
    call(a, 'push', track=True)
    git(a, 'tag', 'origin/main')
    assert call(a, 'sync_info')['upstream'] == 'origin/main'
    git(a, 'tag', '-d', 'main', 'origin/main')
    call(b, 'fetch')
    git(b, 'switch', '-q', '-C', 'main', 'origin/main')
    (b / 'cache').mkdir()
    (b / 'cache/file').write_text('remote')
    git(b, 'add', 'cache/file')
    git(b, 'commit', '-qm', 'new file')
    second = git(b, 'rev-parse', 'HEAD')
    call(b, 'push')
    (a / '.git/info/exclude').write_text('cache\ncache.tmp\n')
    (a / 'cache.tmp').write_text('unrelated')
    (a / 'cache').mkdir()
    local = a / 'cache/file'
    local.write_text('local')
    for action in ('', 'ff-only', 'merge', 'rebase'):
        call(a, 'pull', fail=True, action=action, autoStash=bool(action))
        assert git(a, 'rev-parse', 'HEAD') == first and local.read_text() == 'local'
    git(a, 'branch', 'topic', second)
    call(a, 'merge_ff', fail=True, target='topic')
    assert git(a, 'rev-parse', 'HEAD') == first and local.read_text() == 'local'
    local.unlink()
    local.parent.rmdir()
    local.parent.write_text('ignored file blocking a new directory')
    call(a, 'pull', fail=True)
    assert local.parent.is_file() and git(a, 'rev-parse', 'HEAD') == first
    local.parent.unlink()
    call(a, 'pull', action='ff-only')
    assert git(a, 'rev-parse', 'HEAD') == second
    assert (a / 'cache.tmp').read_text() == 'unrelated'
    print('PASS: same-name tags, batch and explicit pull, local merge, ignored file and directory collisions')
