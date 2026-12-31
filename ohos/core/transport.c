// Run one named operation per worker. Never invoke a credential helper or
// follow a repository URL rewrite with credentials entered for another host.
#include <git2.h>
#include <limits.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
struct auth {
  const char *url, *user, *token;
  int attempted, rejected, stale;
  const char *lease;
  const char *key, *current;
  const unsigned char *pin;
  unsigned char *observed;
  size_t origin_len;
  int mismatch, modules, depth, verified;
  char progress[PATH_MAX], cancel[PATH_MAX];
  int last, cancelled;
};
static int report(struct auth *a, int percent) {
  if (!access(a->cancel, F_OK)) {
    a->cancelled = 1;
    return GIT_EUSER;
  }
  if (percent != a->last) {
    FILE *file = fopen(a->progress, "w");
    if (file) {
      fprintf(file, "%d", percent);
      fclose(file);
    }
    a->last = percent;
  }
  return 0;
}
static int receive(const git_indexer_progress *s, void *data) {
  return report(data, s->total_objects
                          ? (int)(85.0 * s->received_objects / s->total_objects)
                          : 1);
}
static int checkout(git_checkout_notify_t why, const char *path,
                    const git_diff_file *base, const git_diff_file *target,
                    const git_diff_file *workdir, void *data) {
  return report(data, 95);
}
static int host_check(git_cert *cert, int valid, const char *host, void *data) {
  struct auth *a = data;
  git_cert_hostkey *h = (git_cert_hostkey *)cert;
  if (cert->cert_type != GIT_CERT_HOSTKEY_LIBSSH2 ||
      !(h->type & GIT_CERT_SSH_SHA256))
    return GIT_ECERTIFICATE;
  memcpy(a->observed, h->hash_sha256, 32);
  if (!a->pin || memcmp(a->observed, a->pin, 32)) {
    a->mismatch = 1;
    return GIT_ECERTIFICATE;
  }
  a->verified = 1;
  return 0;
}
static int credentials(git_credential **out, const char *url,
                       const char *username, unsigned int types, void *data) {
  struct auth *a = data;
  if (a->key) {
    if (!a->verified || strcmp(url, a->current) || !username || !*a->key ||
        !(types & GIT_CREDENTIAL_SSH_MEMORY) || a->attempted++)
      return GIT_EAUTH;
    return git_credential_ssh_key_memory_new(out, username, NULL, a->key,
                                             *a->token ? a->token : NULL);
  }
  if (a->attempted++ || !*a->token || strcmp(url, a->url) ||
      !(types & GIT_CREDENTIAL_USERPASS_PLAINTEXT))
    return GIT_EAUTH;
  return git_credential_userpass_plaintext_new(out, a->user, a->token);
}
// The server advertises its actual old object here, before pack transfer.
static int negotiate(const git_push_update **updates, size_t n, void *payload) {
  struct auth *a = payload;
  if (n != 1 || git_oid_strcmp(&updates[0]->src, a->lease)) {
    a->stale = 1;
    return GIT_EUSER;
  }
  return 0;
}
static int update(const char *ref, const char *status, void *data) {
  if (status)
    ((struct auth *)data)->rejected = 1;
  return 0;
}
// Only follow same-authority gitlinks. No arbitrary local helper, URL
// rewrite, redirection or forwarding HTTPS tokens to another repository.
static int safe_parts(const char *s) {
  if (!s || !*s || *s == '/' || strchr(s, 92))
    return 0;
  while (s) {
    if (!*s || *s == '.' || *s == '/')
      return 0;
    s = strchr(s, '/');
    if (s)
      ++s;
  }
  return 1;
}
static int recurse(git_submodule *sm, const char *name, void *data) {
  struct auth *a = data;
  git_repository *child = NULL;
  git_buf resolved = GIT_BUF_INIT;
  const char *raw = git_submodule_url(sm), *prev = a->current;
  int rc = -106;
  if (!git_submodule_index_id(sm))
    return 0;
  if (++a->modules > 128 || a->depth >= 8 || !safe_parts(name) ||
      !safe_parts(git_submodule_path(sm)) || !raw || report(a, 96) ||
      git_submodule_resolve_url(&resolved, git_submodule_owner(sm), raw))
    goto done;
  if (strncmp(resolved.ptr, a->url, a->origin_len) ||
      strpbrk(resolved.ptr + a->origin_len, "@?#\\"))
    goto done;
  git_submodule_update_options opts = GIT_SUBMODULE_UPDATE_OPTIONS_INIT;
  a->current = resolved.ptr;
  a->attempted = a->verified = 0;
  opts.fetch_opts.follow_redirects = GIT_REMOTE_REDIRECT_NONE;
  opts.fetch_opts.callbacks.credentials = credentials;
  if (a->key)
    opts.fetch_opts.callbacks.certificate_check = host_check;
  opts.fetch_opts.callbacks.transfer_progress = receive;
  opts.fetch_opts.callbacks.payload = a;
  opts.checkout_opts.notify_flags = GIT_CHECKOUT_NOTIFY_ALL;
  opts.checkout_opts.notify_cb = checkout;
  opts.checkout_opts.notify_payload = a;
  if (git_submodule_update(sm, 1, &opts) || git_submodule_open(&child, sm))
    goto done;
  a->depth++;
  rc = git_submodule_foreach(child, recurse, a);
  a->depth--;
done:
  a->current = prev;
  git_buf_dispose(&resolved);
  git_repository_free(child);
  return rc;
}
int transfer(const char *root, const char *ca, const char *url,
             const char *user, const char *token, char *refspec, int push,
             const char *job, int depth, const char *key,
             const unsigned char *pin, unsigned char *observed, int recursive,
             size_t origin_len, const char *lease, int prune) {
  git_repository *repo = NULL;
  git_remote *remote = NULL;
  git_strarray refs = {&refspec, 1};
  struct auth a = {.url = url,
                   .key = key,
                   .observed = observed,
                   .current = url,
                   .pin = pin,
                   .origin_len = origin_len,
                   .user = user,
                   .token = token,
                   .last = -1};
  int rc = -1;
  if (git_libgit2_init() < 0)
    return -1;
  // HarmonyOS presents the picker-authorized directory through a virtual
  // file owner. Only open the exact root validated by the native host.
  if (git_libgit2_opts(GIT_OPT_SET_OWNER_VALIDATION, 0) ||
      git_libgit2_opts(GIT_OPT_SET_SSL_CERT_LOCATIONS, ca, NULL))
    goto done;
  if (*job) {
    if (snprintf(a.progress, sizeof(a.progress), "%s/percent", job) >=
            PATH_MAX ||
        snprintf(a.cancel, sizeof(a.cancel), "%s/cancel", job) >= PATH_MAX)
      goto done;
    git_clone_options opts = GIT_CLONE_OPTIONS_INIT;
    opts.local = GIT_CLONE_NO_LOCAL;
    if (*refspec)
      opts.checkout_branch = refspec;
    opts.fetch_opts.depth = depth;
    opts.fetch_opts.follow_redirects = GIT_REMOTE_REDIRECT_NONE;
    opts.fetch_opts.proxy_opts.type = GIT_PROXY_AUTO;
    opts.fetch_opts.callbacks.credentials = credentials;
    if (key)
      opts.fetch_opts.callbacks.certificate_check = host_check;
    opts.fetch_opts.callbacks.transfer_progress = receive;
    opts.fetch_opts.callbacks.payload = &a;
    opts.checkout_opts.notify_flags = GIT_CHECKOUT_NOTIFY_ALL;
    opts.checkout_opts.notify_cb = checkout;
    opts.checkout_opts.notify_payload = &a;
    if (report(&a, 0)) {
      rc = -104;
      goto done;
    }
    rc = git_clone(&repo, url, root, &opts);
    if (!rc && recursive && git_submodule_foreach(repo, recurse, &a))
      rc = -106;
    goto result;
  }
  if (git_repository_open_ext(&repo, root, GIT_REPOSITORY_OPEN_NO_SEARCH, NULL))
    goto done;
  git_remote_create_options create = GIT_REMOTE_CREATE_OPTIONS_INIT;
  create.repository = repo;
  create.flags = GIT_REMOTE_CREATE_SKIP_INSTEADOF;
  if (git_remote_create_with_opts(&remote, url, &create))
    goto done;
  if (push) {
    git_push_options opts = GIT_PUSH_OPTIONS_INIT;
    opts.follow_redirects = GIT_REMOTE_REDIRECT_NONE;
    opts.proxy_opts.type = GIT_PROXY_AUTO;
    opts.callbacks.credentials = credentials;
    if (key)
      opts.callbacks.certificate_check = host_check;
    if (*lease) {
      a.lease = lease;
      opts.callbacks.push_negotiation = negotiate;
    }
    opts.callbacks.push_update_reference = update;
    opts.callbacks.payload = &a;
    rc = git_remote_push(remote, &refs, &opts);
    if (a.rejected || rc == GIT_ENONFASTFORWARD)
      rc = -102;
  } else {
    git_fetch_options opts = GIT_FETCH_OPTIONS_INIT;
    opts.follow_redirects = GIT_REMOTE_REDIRECT_NONE;
    opts.proxy_opts.type = GIT_PROXY_AUTO;
    opts.callbacks.credentials = credentials;
    if (key)
      opts.callbacks.certificate_check = host_check;
    opts.callbacks.payload = &a;
    opts.prune = prune ? GIT_FETCH_PRUNE : GIT_FETCH_NO_PRUNE;
    rc = git_remote_fetch(remote, &refs, &opts, "Gitilla fetch");
  }
result:
  if (rc && rc != -106 && rc != -102 && (a.attempted || rc == GIT_EAUTH))
    rc = -101;
  if (rc == GIT_ECERTIFICATE)
    rc = -103;
  if (a.stale)
    rc = -107;
  if (a.mismatch)
    rc = -105;
  if (a.cancelled)
    rc = -104;
done:
  git_remote_free(remote);
  git_repository_free(repo);
  git_libgit2_shutdown();
  return rc;
}
