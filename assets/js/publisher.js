// 글+이미지를 Git Data API로 한 커밋에 게시·수정·삭제한다 (blob → tree → commit → ref 갱신).
// 한 커밋으로 올리면 Actions가 한 번만 실행되어 파일별 커밋의 중복 실행·충돌을 피한다.

const Publisher = (() => {
    class PublishError extends Error {
        constructor(message, status) {
            super(message);
            this.status = status;
        }
    }

    // UTF-8 문자열 → base64
    function textToBase64(text) {
        return bytesToBase64(new TextEncoder().encode(text));
    }

    function bytesToBase64(bytes) {
        let binary = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return btoa(binary);
    }

    function base64ToText(base64) {
        const binary = atob(base64.replace(/\s/g, ''));
        return new TextDecoder().decode(Uint8Array.from(binary, ch => ch.charCodeAt(0)));
    }

    // 글 하나에 속한 파일: 폴더 글(<slug>/index.md)은 폴더 안의 파일(다른 .md 제외), 그 외에는 .md 하나
    function postFiles(files, postPath) {
        const isFolderPost = /^mdposts\/[^/]+\/.+\/index\.md$/.test(postPath);
        const dir = postPath.slice(0, postPath.lastIndexOf('/') + 1);
        return files.filter(file => file.path === postPath ||
            (isFolderPost && file.path.startsWith(dir) && !file.path.endsWith('.md')));
    }

    function describeError(status) {
        if (status === 401) return '토큰이 만료되었거나 유효하지 않습니다. 다시 로그인하세요.';
        if (status === 403) return '이 토큰으로는 쓰기가 거부되었습니다. 토큰의 Contents 권한이 Read and write인지, 브랜치 보호 규칙이 없는지 확인하세요.';
        if (status === 404) return '저장소 또는 대상을 찾을 수 없습니다. 토큰의 저장소 접근 범위를 확인하세요.';
        if (status === 422) return '요청이 거부되었습니다. (이미 있는 글이거나 충돌)';
        return `GitHub 응답 오류 (${status})`;
    }

    // 실패 응답 → PublishError. 원인 파악을 위해 실패 단계와 GitHub 메시지를 덧붙인다.
    async function failure(res, step) {
        let detail = '';
        try {
            const body = await res.json();
            detail = body && body.message ? body.message : '';
        } catch (e) { /* 본문 없음 */ }
        const suffix = detail ? ` [${step}: ${detail}]` : ` [${step}]`;
        return new PublishError(describeError(res.status) + suffix, res.status);
    }

    // api(path, options) → Response. 기본은 Auth.apiFetch.
    function create(api = (path, options) => Auth.apiFetch(path, options)) {
        const repoPath = `/repos/${Auth.OWNER}/${Auth.REPO}`;

        async function call(step, path, options, okStatuses = [200, 201]) {
            const res = await api(path, options);
            if (!okStatuses.includes(res.status)) throw await failure(res, step);
            return res.status === 204 ? null : res.json();
        }

        function jsonBody(method, body) {
            return { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } };
        }

        // 경로가 이미 저장소에 있는지 (404 이외의 오류는 예외)
        async function exists(path, branch) {
            const res = await api(`${repoPath}/contents/${path}?ref=${encodeURIComponent(branch)}`, { cache: 'no-store' });
            if (res.status === 404) return false;
            if (res.status === 200) return true;
            throw await failure(res, '중복 확인');
        }

        // post: { project, isNewProject, slug, title, markdown, images: [{ name, base64 }] }
        async function publish(post, onProgress = () => {}) {
            const repo = await call('저장소 조회', repoPath);
            const branch = repo.default_branch;

            onProgress('중복 확인 중...');
            if (post.isNewProject && await exists(`mdposts/${post.project}`, branch)) {
                throw new PublishError(`이미 같은 slug(${post.project})의 프로젝트가 저장소에 있습니다.`, 422);
            }
            const dirPath = `mdposts/${post.project}/${post.slug}`;
            if (await exists(dirPath, branch) || await exists(`${dirPath}.md`, branch)) {
                throw new PublishError(`이미 같은 slug(${post.slug})의 글이 저장소에 있습니다.`, 422);
            }

            const files = [{ name: 'index.md', base64: textToBase64(post.markdown) }].concat(post.images);
            const uploaded = await uploadFiles(files, onProgress);
            const entries = uploaded.map(file => fileEntry(`${dirPath}/${file.name}`, file.sha));
            return commit(branch, `글 게시: ${post.title}`, () => entries, onProgress);
        }

        function fileEntry(path, sha) {
            return { path, mode: '100644', type: 'blob', sha };
        }

        // 파일마다 blob 생성. 이미 저장소에 있는 파일(sha 있음)은 그대로 쓴다. → [{ name, sha }]
        async function uploadFiles(files, onProgress) {
            const total = files.filter(file => !file.sha).length;
            const uploaded = [];
            let count = 0;
            for (const file of files) {
                if (file.sha) {
                    uploaded.push({ name: file.name, sha: file.sha });
                    continue;
                }
                onProgress(`파일 업로드 중... (${++count}/${total})`);
                const blob = await call('파일 업로드', `${repoPath}/git/blobs`,
                    jsonBody('POST', { content: file.base64, encoding: 'base64' }));
                uploaded.push({ name: file.name, sha: blob.sha });
            }
            return uploaded;
        }

        // 브랜치의 최신 커밋. GitHub 응답은 브라우저에 60초간 캐시되므로 캐시를 쓰지 않는다.
        async function latestCommit(branch) {
            const ref = await call('브랜치 조회', `${repoPath}/git/ref/heads/${branch}`, { cache: 'no-store' });
            return call('커밋 조회', `${repoPath}/git/commits/${ref.object.sha}`);
        }

        // 최신 커밋 위에 새 커밋을 만든다. Actions 봇 커밋 등으로 ref가 앞서 나갔으면 한 번 재시도.
        // makeEntries(트리 sha) → 변경할 트리 항목 (sha가 null이면 파일 삭제)
        async function commit(branch, message, makeEntries, onProgress) {
            for (let attempt = 0; attempt < 2; attempt++) {
                onProgress('커밋 생성 중...');
                const parent = await latestCommit(branch);
                const entries = await makeEntries(parent.tree.sha);
                if (entries.length === 0) throw new PublishError('변경된 내용이 없습니다.');
                const tree = await call('트리 생성', `${repoPath}/git/trees`,
                    jsonBody('POST', { base_tree: parent.tree.sha, tree: entries }));
                const created = await call('커밋 생성', `${repoPath}/git/commits`,
                    jsonBody('POST', { message, tree: tree.sha, parents: [parent.sha] }));

                const res = await api(`${repoPath}/git/refs/heads/${branch}`,
                    jsonBody('PATCH', { sha: created.sha, force: false }));
                if (res.status === 200) {
                    return { commitUrl: created.html_url, commitSha: created.sha, treeSha: tree.sha };
                }
                if (res.status !== 422 || attempt === 1) throw await failure(res, '브랜치 갱신');
            }
        }

        // ---------- 기존 글 ----------

        // mdposts/ 아래의 모든 파일 [{ path, sha }]. treeSha를 생략하면 최신 커밋 기준
        async function listFiles(treeSha) {
            if (!treeSha) {
                const repo = await call('저장소 조회', repoPath);
                treeSha = (await latestCommit(repo.default_branch)).tree.sha;
            }
            const tree = await call('글 목록 조회', `${repoPath}/git/trees/${treeSha}?recursive=1`);
            if (tree.truncated) throw new PublishError('저장소 파일이 너무 많아 글 목록을 모두 읽지 못했습니다.');
            return tree.tree.filter(item => item.type === 'blob' && item.path.startsWith('mdposts/'))
                .map(({ path, sha }) => ({ path, sha }));
        }

        async function readBase64(sha) {
            const blob = await call('파일 읽기', `${repoPath}/git/blobs/${sha}`);
            return blob.content.replace(/\s/g, '');
        }

        async function readText(sha) {
            return base64ToText(await readBase64(sha));
        }

        // 불러온 뒤 다른 곳에서 바뀐 글을 덮어쓰거나 지우지 않도록 확인한다
        function assertUnchanged(files, original) {
            const current = files.find(file => file.path === original.path);
            if (!current) throw new PublishError('이 글은 이미 삭제되었거나 옮겨졌습니다. 목록을 새로고침하세요.', 409);
            if (current.sha !== original.sha) {
                throw new PublishError('불러온 뒤 다른 곳에서 글이 수정되었습니다. 목록을 새로고침하고 다시 불러오세요.', 409);
            }
        }

        // 프로젝트 이름·설명을 가진 글이 프로젝트를 떠나면, 남은 글 하나에 그 정보를 넘긴다
        async function handOverProjectInfo(files, original) {
            if (!original.projectInfo) return [];
            const rest = files.filter(file => file.path.startsWith(`mdposts/${original.project}/`) &&
                file.path.endsWith('.md') && file.path !== original.path);
            let heir = null;
            for (const file of rest) {
                const text = await readText(file.sha);
                if (PostLib.hasProjectInfo(text)) return [];
                const updated = heir ? null : PostLib.addProjectInfo(text, original.projectInfo);
                if (updated) heir = { path: file.path, text: updated };
            }
            if (!heir) return [];
            const [blob] = await uploadFiles([{ name: heir.path, base64: textToBase64(heir.text) }], () => {});
            return [fileEntry(heir.path, blob.sha)];
        }

        // post: publish()와 같다. 단 images에는 기존 파일 { name, sha }도 올 수 있다.
        // original: 불러온 시점의 글 { path, sha, project, projectInfo, files: [{ path, sha }] }
        async function update(post, original, onProgress = () => {}) {
            const repo = await call('저장소 조회', repoPath);
            const dirPath = `mdposts/${post.project}/${post.slug}`;
            const oldDir = original.path.slice(0, original.path.lastIndexOf('/') + 1);

            const makeEntries = async (treeSha) => {
                const files = await listFiles(treeSha);
                assertUnchanged(files, original);
                if (post.isNewProject && files.some(file => file.path.startsWith(`mdposts/${post.project}/`))) {
                    throw new PublishError(`이미 같은 slug(${post.project})의 프로젝트가 저장소에 있습니다.`, 422);
                }
                const own = postFiles(files, original.path);
                const ownPaths = own.map(file => file.path);
                const occupied = files.some(file => !ownPaths.includes(file.path) &&
                    (file.path === `${dirPath}.md` || file.path === `${dirPath}/index.md` ||
                        (`${dirPath}/` !== oldDir && file.path.startsWith(`${dirPath}/`))));
                if (occupied) throw new PublishError(`이미 같은 slug(${post.slug})의 글이 저장소에 있습니다.`, 422);

                // 새 위치에 있어야 할 파일. 불러온 뒤 폴더에 추가된 파일도 함께 옮긴다.
                const next = new Map(uploaded.map(file => [`${dirPath}/${file.name}`, file.sha]));
                own.filter(file => !original.files.some(known => known.path === file.path)).forEach(file => {
                    const path = `${dirPath}/${file.path.slice(oldDir.length)}`;
                    if (!next.has(path)) next.set(path, file.sha);
                });

                const entries = own.filter(file => !next.has(file.path)).map(file => fileEntry(file.path, null));
                next.forEach((sha, path) => {
                    if (!own.some(file => file.path === path && file.sha === sha)) entries.push(fileEntry(path, sha));
                });
                if (post.project !== original.project) entries.push(...await handOverProjectInfo(files, original));
                return entries;
            };

            const uploaded = await uploadFiles(
                [{ name: 'index.md', base64: textToBase64(post.markdown) }].concat(post.images), onProgress);
            return commit(repo.default_branch, `글 수정: ${post.title}`, makeEntries, onProgress);
        }

        // original: { path, sha, project, projectInfo, title }
        async function remove(original, onProgress = () => {}) {
            const repo = await call('저장소 조회', repoPath);
            return commit(repo.default_branch, `글 삭제: ${original.title}`, async (treeSha) => {
                const files = await listFiles(treeSha);
                assertUnchanged(files, original);
                return postFiles(files, original.path).map(file => fileEntry(file.path, null))
                    .concat(await handOverProjectInfo(files, original));
            }, onProgress);
        }

        return { publish, update, remove, listFiles, readText, readBase64 };
    }

    return { create, PublishError, postFiles, textToBase64, bytesToBase64 };
})();
