// Run one named operation per worker. Never invoke a credential helper or
// follow a repository URL rewrite with credentials entered for another host.
#include <git2.h>
#include <string.h>
struct auth {
    const char *url, *user, *token;
    int attempted, rejected;
};
static int credentials(git_credential **out, const char *url, const char *username,
                       unsigned int types, void *data) {
    struct auth *a = data;
    if (a->attempted++ || !*a->token || strcmp(url, a->url) ||
        !(types & GIT_CREDENTIAL_USERPASS_PLAINTEXT))
        return GIT_EAUTH;
    return git_credential_userpass_plaintext_new(out, a->user, a->token);
}
static int update(const char *ref, const char *status, void *data) {
    if (status) ((struct auth *)data)->rejected = 1;
    return 0;
}
int transfer(const char *root, const char *ca, const char *url, const char *user,
             const char *token, char *refspec, int push) {
    git_repository *repo = NULL;
    git_remote *remote = NULL;
    git_strarray refs = {&refspec, 1};
    struct auth a = { url, user, token, 0, 0 };
    int rc = -1;
    if (git_libgit2_init() < 0) return -1;
    // HarmonyOS presents the picker-authorized directory through a virtual
    // file owner. Only open the exact root validated by the native host.
    if (git_libgit2_opts(GIT_OPT_SET_OWNER_VALIDATION, 0) ||
        git_libgit2_opts(GIT_OPT_SET_SSL_CERT_LOCATIONS, ca, NULL) ||
        git_repository_open_ext(&repo, root, GIT_REPOSITORY_OPEN_NO_SEARCH, NULL))
        goto done;
    git_remote_create_options create = GIT_REMOTE_CREATE_OPTIONS_INIT;
    create.repository = repo;
    create.flags = GIT_REMOTE_CREATE_SKIP_INSTEADOF;
    if (git_remote_create_with_opts(&remote, url, &create)) goto done;
    if (push) {
        git_push_options opts = GIT_PUSH_OPTIONS_INIT;
        opts.follow_redirects = GIT_REMOTE_REDIRECT_NONE;
        opts.proxy_opts.type = GIT_PROXY_AUTO;
        opts.callbacks.credentials = credentials;
        opts.callbacks.push_update_reference = update;
        opts.callbacks.payload = &a;
        rc = git_remote_push(remote, &refs, &opts);
        if (a.rejected || rc == GIT_ENONFASTFORWARD) rc = -102;
    } else {
        git_fetch_options opts = GIT_FETCH_OPTIONS_INIT;
        opts.follow_redirects = GIT_REMOTE_REDIRECT_NONE;
        opts.proxy_opts.type = GIT_PROXY_AUTO;
        opts.callbacks.credentials = credentials;
        opts.callbacks.payload = &a;
        opts.prune = GIT_FETCH_NO_PRUNE;
        rc = git_remote_fetch(remote, &refs, &opts, "Gitilla fetch");
    }
    if (rc && rc != -102 && (a.attempted || rc == GIT_EAUTH)) rc = -101;
    if (rc == GIT_ECERTIFICATE) rc = -103;
done:
    git_remote_free(remote);
    git_repository_free(repo);
    git_libgit2_shutdown();
    return rc;
}
