"""Run against the offline worker with throwaway local repositories only."""
import json
import os
from pathlib import Path
import shutil
import subprocess as sp
import tempfile
import unittest

worker = Path(__file__).resolve().parents[1] / 'core/target/release/graph'
identity = dict(author='App Account', email='app@example.invalid')


class HistoryTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_') and k != 'EMAIL'}
        self.env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL='/dev/null',
                        GITILLA_TEST_FILES='1', GIT_TERMINAL_PROMPT='0')
        self.p = self.root / 'repo'
        self.p.mkdir()
        self.git('init', '-qb', 'main')
        self.file = self.p / 'data'
        self.journal = ''
        self.base = self.commit('base')
        self.tip = self.commit('local')

    def git(self, *args):
        return sp.check_output(['git', '-C', self.p, '-c', 'user.name=Seed',
                                '-c', 'user.email=seed@example.invalid', *args],
                               text=True, env=self.env).strip()

    def commit(self, name):
        self.file.write_text(name)
        self.git('add', 'data')
        self.git('commit', '-qm', name)
        return self.git('rev-parse', 'HEAD')

    def call(self, op, fail=False, **params):
        request = dict(op=op, journal=self.journal, **identity, **params)
        result = json.loads(sp.check_output([worker, self.p, 'workspace', self.root],
                                            input=json.dumps(request).encode(), env=self.env))
        self.journal = result.get('journal', self.journal)
        self.assertEqual('error' in result, fail, (op, result.get('error')))
        return result.get('data')

    def undo(self, direction='undo', fail=False):
        step = self.call('repository_undo_state')[direction]
        self.assertTrue(step and not step['blocked'], step)
        self.call('repository_undo', direction=direction, step=step['id'], confirm=True, fail=fail)

    def reset(self, fail=False):
        self.call('reset', fail=fail, id=self.base, expectedHead=self.tip, expectedBranch='main',
                  target='hard', confirm=True)

    def fail_snapshot(self):
        # Inject a failed stash command, without affecting real Git or the bundled build.
        shim = self.root / 'git'
        shim.write_text('#!/bin/sh\ncase " $* " in *" stash create "*) exit 42;; esac\n'
                        'exec "' + shutil.which('git') + '" "$@"\n')
        shim.chmod(0o700)
        self.env['PATH'] = str(self.root) + os.pathsep + self.env['PATH']

    def test_reset_refuses_failed_snapshot(self):
        self.file.write_text('keep')
        self.fail_snapshot()
        self.reset(fail=True)
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.tip)
        self.assertEqual(self.file.read_text(), 'keep')

    def test_reset_undo_and_failed_redo(self):
        self.file.write_text('staged')
        self.git('add', 'data')
        self.file.write_text('unstaged')
        self.reset()
        self.undo()
        self.assertEqual(self.file.read_text(), 'unstaged')
        self.assertEqual(self.git('show', ':data'), 'staged')
        self.fail_snapshot()
        self.undo('redo', fail=True)
        self.assertEqual(self.file.read_text(), 'unstaged')
        self.assertEqual(self.git('show', ':data'), 'staged')

    def test_rewrite_uses_app_identity(self):
        new = self.call('repository_reword', expectedHead=self.tip, id=self.tip, summary='edit')
        self.check_identity()
        self.call('repository_squash', expectedHead=new['head'], ids=[new['id']], summary='joined')
        self.check_identity()

    def check_identity(self):
        self.assertEqual(self.git('log', '-1', '--format=%an/%cn/%ce'),
                         'Seed/App Account/app@example.invalid')

    def pull(self, mode, abort=False, auto=False):
        remote = self.root / 'origin.git'
        self.git('init', '--bare', '-qb', 'main', remote)
        self.git('remote', 'add', 'origin', remote.as_uri())
        self.git('switch', '-qc', 'incoming', self.base)
        self.commit('incoming')
        self.git('push', '-q', 'origin', 'HEAD:main')
        self.git('switch', '-q', 'main')
        if auto:
            self.git('reset', '--hard', self.base)
            self.file.write_text('local changes')
        msg = self.call('pull', action=mode, remote='origin', target='main', branch='main',
                        url=remote.as_uri(), autoStash=auto)
        self.assertIn('冲突', msg)
        step = self.call('repository_undo_state')['undo']
        if auto:
            self.assertEqual(step['kind'], 'pull')
            self.assertTrue(self.git('stash', 'list'))
            return
        self.assertIsNone(step)
        if not abort:
            self.file.write_text('resolved')
            self.git('add', 'data')
        state = self.call('repository_commit_operation', kind=mode,
                          action='abort' if abort else 'continue')
        self.assertFalse(state['active'])
        step = self.call('repository_undo_state')['undo']
        if abort:
            self.assertIsNone(step)
        else:
            self.assertEqual(step['kind'], 'pull')
            self.undo()
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.tip)
        self.assertEqual(self.git('branch', '--show-current'), 'main')
        self.assertEqual(self.file.read_text(), 'local')

    def test_merge_continue(self):
        self.pull('merge')

    def test_rebase_continue(self):
        self.pull('rebase')

    def test_merge_abort(self):
        self.pull('merge', abort=True)

    def test_rebase_abort(self):
        self.pull('rebase', abort=True)

    def test_autostash_conflict_after_pull(self):
        self.pull('ff-only', auto=True)


if __name__ == '__main__':
    unittest.main()
