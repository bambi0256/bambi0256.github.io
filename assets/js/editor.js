// 글 작성 UI: 폼, 이미지(브라우저 메모리 보관), 미리보기, 게시, 기존 글 수정·삭제

const Editor = (() => {
    const CUSTOM_COVER = '__custom__';
    const NEW_PROJECT = '__new__';
    const PREVIEW_STYLE = `
        body { font-family: sans-serif; line-height: 1.7; color: #343434; padding: 0 12px; }
        img { max-width: 100%; }
        pre { background: #272822; color: #f8f8f2; padding: 12px; overflow-x: auto; border-radius: 6px; }
        code { background: #f3f3f3; padding: 1px 4px; border-radius: 4px; }
        pre code { background: none; padding: 0; }
        blockquote { border-left: 4px solid #FFDE59; margin: 0; padding-left: 12px; color: #666; }
        table { border-collapse: collapse; } td, th { border: 1px solid #ccc; padding: 4px 8px; }
    `;

    let initialized = false;
    let projectsData = [];
    let metadata = [];        // 마지막 빌드의 프로젝트·글 정보 (projects-metadata.json)
    let posts = [];           // 저장소의 기존 글 { path, sha, project, slug, title, date }
    let postInfo = {};        // 빌드 정보에 없는 글의 원문 정보 (blob sha → { slug, title, date, projectTitle })
    let images = [];          // 새 이미지 { name, file, dataUrl }, 기존 이미지 { name, sha, dataUrl }
    let editing = null;       // 수정 중인 글 { path, sha, project, slug, title, projectInfo, extraLines, files }
    let slugEdited = false;   // 사용자가 slug를 직접 수정했는지
    let dirty = false;        // 게시하지 않은 입력이 있는지
    let previewTimer = null;

    const el = {};

    function $(id) {
        return document.getElementById(id);
    }

    // ---------- 프로젝트 / slug ----------

    async function loadProjects() {
        try {
            const res = await fetch('/json/projects-metadata.json', { cache: 'no-cache' });
            metadata = res.ok ? await res.json() : [];
        } catch (e) {
            metadata = [];
        }

        projectsData = metadata;
        renderProjectOptions();
    }

    // 프로젝트 선택 목록: 기존 프로젝트 + "새 프로젝트". 프로젝트가 없으면 새 프로젝트가 기본 선택
    function renderProjectOptions(selected) {
        el.project.innerHTML = '';
        projectsData.forEach(({ config }) => {
            const option = document.createElement('option');
            option.value = config.slug;
            option.textContent = config.title;
            el.project.appendChild(option);
        });

        const create = document.createElement('option');
        create.value = NEW_PROJECT;
        create.textContent = '+ 새 프로젝트 만들기';
        el.project.appendChild(create);

        const known = projectsData.some(p => p.config.slug === selected);
        el.project.value = known ? selected : (projectsData.length > 0 ? projectsData[0].config.slug : NEW_PROJECT);
        updateNewProjectBox();
    }

    function isNewProject() {
        return el.project.value === NEW_PROJECT;
    }

    function updateNewProjectBox() {
        el.newProjectBox.hidden = !isNewProject();
    }

    function existingSlugs(project) {
        const data = projectsData.find(p => p.config.slug === project);
        const slugs = data ? data.posts.map(post => post.slug) : [];
        // 수정 중인 글 자신의 slug는 중복이 아니다
        return editing && editing.project === project ? slugs.filter(slug => slug !== editing.slug) : slugs;
    }

    function refreshSlugSuggestion() {
        if (slugEdited) return;
        el.slug.value = PostLib.suggestSlug(el.date.value, isNewProject() ? [] : existingSlugs(el.project.value));
    }

    // ---------- 이미지 ----------

    function readAsDataUrl(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
        });
    }

    // 이미지를 목록에 추가하고, 추가된 이름을 돌려준다
    async function addImages(fileList) {
        const messages = [];
        const added = [];
        for (const file of fileList) {
            const error = PostLib.validateImageFile(file.name, file.size);
            if (error) {
                messages.push(error);
                continue;
            }
            const name = PostLib.sanitizeFilename(file.name, images.map(image => image.name));
            images.push({ name, file, dataUrl: await readAsDataUrl(file) });
            added.push(name);
        }
        el.imageInput.value = '';
        dirty = true;
        renderImages();
        if (messages.length > 0) showMessages(messages, []);
        schedulePreview();
        return added;
    }

    function removeImage(name) {
        images = images.filter(image => image.name !== name);
        dirty = true;
        renderImages();
        schedulePreview();
    }

    function insertImages(names) {
        MdToolbar.insert(el.body, names.map(name => `![${name}](${name})`).join('\n\n'));
    }

    function renderImages() {
        el.imageList.innerHTML = '';
        images.forEach(image => {
            const item = document.createElement('li');

            const thumb = document.createElement('img');
            thumb.src = image.dataUrl;
            thumb.alt = image.name;

            const label = document.createElement('span');
            label.textContent = image.name;

            const insert = document.createElement('button');
            insert.type = 'button';
            insert.textContent = '본문에 삽입';
            insert.addEventListener('click', () => insertImages([image.name]));

            const remove = document.createElement('button');
            remove.type = 'button';
            remove.textContent = '제거';
            remove.addEventListener('click', () => removeImage(image.name));

            item.append(thumb, label, insert, remove);
            el.imageList.appendChild(item);
        });
        renderCoverOptions();
    }

    function renderCoverOptions() {
        const previous = el.cover.value;
        el.cover.innerHTML = '';

        const addOption = (value, text) => {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = text;
            el.cover.appendChild(option);
        };
        addOption('', '(선택)');
        images.forEach(image => addOption(image.name, image.name));
        addOption(CUSTOM_COVER, '직접 입력 (/assets/image/... 경로)');

        const stillExists = Array.from(el.cover.options).some(option => option.value === previous);
        el.cover.value = stillExists ? previous : '';
        el.coverPath.hidden = el.cover.value !== CUSTOM_COVER;
    }

    // ---------- 폼 값 ----------

    function getPost() {
        const cover = el.cover.value === CUSTOM_COVER ? el.coverPath.value.trim() : el.cover.value;
        const creating = isNewProject();
        return {
            project: creating ? el.newProjectSlug.value.trim() : el.project.value,
            newProject: creating
                ? { title: el.newProjectTitle.value, description: el.newProjectDescription.value }
                : null,
            // 프로젝트를 옮기면 이전 프로젝트의 이름·설명은 가져가지 않는다
            projectInfo: editing && editing.project === el.project.value ? editing.projectInfo : null,
            extraLines: editing ? editing.extraLines : [],
            title: el.title.value,
            date: el.date.value,
            slug: el.slug.value.trim(),
            mainImage: cover,
            tags: PostLib.parseTags(el.tags.value),
            excerpt: el.excerpt.value,
            body: el.body.value
        };
    }

    function getContext(post) {
        return {
            projects: projectsData.map(p => p.config.slug),
            existingSlugs: existingSlugs(post.project),
            imageNames: images.map(image => image.name)
        };
    }

    function showMessages(errors, warnings) {
        el.messages.innerHTML = '';
        errors.forEach(text => {
            const item = document.createElement('li');
            item.className = 'error';
            item.textContent = text;
            el.messages.appendChild(item);
        });
        warnings.forEach(text => {
            const item = document.createElement('li');
            item.className = 'warning';
            item.textContent = `주의: ${text}`;
            el.messages.appendChild(item);
        });
    }

    // ---------- 미리보기 ----------

    function renderPreviewHtml(body) {
        const html = marked.parse(body, { gfm: true });
        const doc = new DOMParser().parseFromString(html, 'text/html');
        doc.querySelectorAll('img').forEach(img => {
            const src = img.getAttribute('src');
            const image = images.find(item => item.name === src);
            if (image) img.setAttribute('src', image.dataUrl);
        });
        return doc.body.innerHTML;
    }

    function updatePreview() {
        const post = getPost();
        const content = renderPreviewHtml(post.body);
        const cover = images.find(image => image.name === post.mainImage);
        const header = `<h1>${escapeHtml(post.title)}</h1>` +
            (cover ? `<img src="${cover.dataUrl}" alt="">` : '');
        el.preview.srcdoc = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>${PREVIEW_STYLE}</style></head>` +
            `<body>${header}${content}</body></html>`;
    }

    function schedulePreview() {
        clearTimeout(previewTimer);
        previewTimer = setTimeout(updatePreview, 250);
    }

    function escapeHtml(text) {
        return text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }

    // ---------- 게시 ----------

    async function toBase64(file) {
        return Publisher.bytesToBase64(new Uint8Array(await file.arrayBuffer()));
    }

    function setStatus(text, isError) {
        el.status.textContent = text;
        el.status.classList.toggle('error', Boolean(isError));
    }

    // 폼을 비우고 새 글 작성 상태로 되돌린다
    function resetForm() {
        const project = el.project.value;
        el.form.reset();
        renderProjectOptions(project);
        images = [];
        slugEdited = false;
        dirty = false;
        setEditing(null);
        el.date.value = PostLib.formatDate(new Date());
        renderImages();
        refreshSlugSuggestion();
        updatePreview();
    }

    async function onSubmit(event) {
        event.preventDefault();
        setStatus('', false);

        const post = getPost();
        const { errors, warnings } = PostLib.validatePost(post, getContext(post));
        showMessages(errors, warnings);
        if (errors.length > 0) return;

        const target = editing;
        const moved = target && (target.project !== post.project || target.slug !== post.slug);
        if (moved && !confirm(`글 주소가 바뀝니다. 이전 주소로는 더 이상 접속할 수 없습니다.\n\n` +
            `${PostLib.postUrl(target.project, target.slug)}\n→ ${PostLib.postUrl(post.project, post.slug)}`)) return;

        setBusy(true);
        try {
            const payload = {
                project: post.project,
                isNewProject: Boolean(post.newProject),
                slug: post.slug,
                title: post.title.trim(),
                markdown: PostLib.buildMarkdown(post),
                images: await Promise.all(images.map(async image => (image.sha
                    ? { name: image.name, sha: image.sha }
                    : { name: image.name, base64: await toBase64(image.file) })))
            };
            const onProgress = text => setStatus(text, false);
            const publisher = Publisher.create();
            const result = target
                ? await publisher.update(payload, target, onProgress)
                : await publisher.publish(payload, onProgress);

            const url = PostLib.postUrl(post.project, post.slug);
            // 빌드 전이라도 다음 글에서 같은 프로젝트를 고르고 slug 중복을 알 수 있도록 목록에 추가
            const known = projectsData.find(p => p.config.slug === post.project);
            if (known) {
                known.posts.push({ slug: post.slug });
            } else {
                projectsData.push({
                    config: { slug: post.project, title: post.newProject.title.trim() },
                    posts: [{ slug: post.slug }]
                });
            }
            resetForm();
            await refreshAfterCommit(result.treeSha, [target && target.path, PostLib.postRepoPath(post.project, post.slug)]);
            renderProjectOptions(post.project);
            refreshSlugSuggestion();
            showMessages([], []);
            setStatus(`${target ? '수정' : '게시'}했습니다. 빌드·배포 후(보통 1~2분) ${url} 에 반영됩니다.`, false);
            console.info('Published:', result.commitUrl);
        } catch (e) {
            setStatus(errorMessage(e, '게시 중 오류가 발생했습니다.'), true);
        } finally {
            setBusy(false);
        }
    }

    function errorMessage(e, fallback) {
        return e instanceof Publisher.PublishError ? e.message : fallback;
    }

    // 저장소에 쓰거나 글을 불러오는 동안 다른 동작을 막는다
    function setBusy(busy) {
        el.publish.disabled = busy;
        el.editCancel.disabled = busy;
        el.manager.querySelectorAll('button').forEach(button => { button.disabled = busy; });
    }

    // ---------- 기존 글 수정·삭제 ----------

    function setManageStatus(text, isError) {
        el.manageStatus.textContent = text;
        el.manageStatus.classList.toggle('error', Boolean(isError));
    }

    function setEditing(post) {
        editing = post;
        el.editBanner.hidden = !post;
        el.editTitle.textContent = post ? post.title : '';
        el.publish.textContent = post ? '수정 게시' : '게시';
    }

    // 저장소의 실제 파일로 글 목록을 만든다. 제목 등은 빌드 정보를 쓰고, 아직 빌드되지 않은 글만 원문을 읽는다.
    async function loadPosts(treeSha) {
        const publisher = Publisher.create();
        const files = await publisher.listFiles(treeSha);
        const built = new Map();
        metadata.forEach(({ posts: list }) => list.forEach(post => {
            if (post.source_path) built.set(post.source_path, post);
        }));

        posts = await Promise.all(files.filter(file => /^mdposts\/[^/]+\/.+\.md$/.test(file.path)).map(async file => {
            let info = built.get(file.path) || postInfo[file.sha];
            if (!info) {
                try {
                    const parsed = PostLib.parseMarkdown(await publisher.readText(file.sha));
                    info = { ...parsed, project_title: parsed.projectInfo ? parsed.projectInfo.title : '' };
                } catch (e) {
                    if (e instanceof Publisher.PublishError) throw e;
                    info = {};
                }
                postInfo[file.sha] = info;
            }
            return {
                path: file.path,
                sha: file.sha,
                project: file.path.split('/')[1],
                slug: PostLib.normalizeSlug(String(info.slug || '')),
                title: String(info.title || file.path),
                date: String(info.date || ''),
                projectTitle: info.project_title || ''
            };
        }));
        posts.sort((a, b) => b.date.localeCompare(a.date) || b.slug.localeCompare(a.slug));
        rebuildProjects();
        renderPosts();
    }

    // 프로젝트 목록도 저장소 기준으로 맞춘다 (글이 모두 사라진 프로젝트 제외, 아직 빌드되지 않은 프로젝트 추가)
    function rebuildProjects() {
        const selected = el.project.value;
        const projects = metadata.filter(({ config, posts: list }) =>
            list.length === 0 || posts.some(post => post.project === config.slug)).map(({ config }) => config);
        posts.forEach(post => {
            if (projects.some(config => config.slug === post.project)) return;
            const titled = posts.find(item => item.project === post.project && item.projectTitle);
            projects.push({ slug: post.project, title: titled ? titled.projectTitle : post.project });
        });
        projectsData = projects.map(config => ({ config, posts: posts.filter(post => post.project === config.slug) }));

        // 새 프로젝트를 입력하던 중이면 선택을 유지한다
        renderProjectOptions(selected);
        if (selected === NEW_PROJECT && dirty) el.project.value = NEW_PROJECT;
        updateNewProjectBox();
        refreshSlugSuggestion();
    }

    function renderPosts() {
        el.manageList.innerHTML = '';
        posts.forEach(post => {
            const item = document.createElement('li');

            const info = document.createElement('div');
            info.className = 'manage-info';
            info.textContent = post.title;
            const detail = document.createElement('small');
            const project = projectsData.find(p => p.config.slug === post.project);
            detail.textContent = [project && project.config.title, post.date, post.slug].filter(Boolean).join(' · ');
            info.appendChild(detail);

            const actions = document.createElement('div');
            actions.className = 'manage-actions';
            [['수정', startEdit], ['삭제', deletePost]].forEach(([text, handler]) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = text;
                button.setAttribute('aria-label', `${post.title} ${text}`);
                button.addEventListener('click', () => handler(post));
                actions.appendChild(button);
            });

            item.append(info, actions);
            el.manageList.appendChild(item);
        });
        setManageStatus(posts.length > 0 ? `글 ${posts.length}개` : '글이 없습니다.', false);
    }

    async function refreshPosts() {
        setBusy(true);
        setManageStatus('글 목록을 불러오는 중...', false);
        try {
            await loadPosts();
        } catch (e) {
            setManageStatus(errorMessage(e, '글 목록을 불러오지 못했습니다.'), true);
        } finally {
            setBusy(false);
        }
    }

    // 커밋 직후의 목록 갱신. 바뀐 글은 빌드 정보가 낡았으므로 원문을 읽게 한다.
    // 커밋은 이미 성공했으므로 목록을 못 읽어도 게시 실패로 다루지 않는다.
    async function refreshAfterCommit(treeSha, changedPaths) {
        metadata.forEach(project => {
            project.posts = project.posts.map(post => (changedPaths.includes(post.source_path)
                ? { ...post, source_path: null } : post));
        });
        try {
            await loadPosts(treeSha);
        } catch (e) {
            setManageStatus('글 목록을 갱신하지 못했습니다. 새로고침을 눌러 주세요.', true);
        }
    }

    function confirmDiscard() {
        return !dirty || confirm('게시하지 않은 내용이 사라집니다. 계속할까요?');
    }

    function mimeType(name) {
        const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
        return `image/${ext === 'jpg' ? 'jpeg' : ext}`;
    }

    // 최신 원문과 파일 목록을 읽는다
    async function readPost(post) {
        const publisher = Publisher.create();
        const files = await publisher.listFiles();
        const current = files.find(file => file.path === post.path);
        if (!current) throw new Publisher.PublishError('이 글은 이미 삭제되었거나 옮겨졌습니다. 목록을 새로고침하세요.');
        const text = await publisher.readText(current.sha);
        return { publisher, text, sha: current.sha, files: Publisher.postFiles(files, post.path) };
    }

    async function startEdit(post) {
        if (!confirmDiscard()) return;
        setBusy(true);
        setManageStatus('글을 불러오는 중...', false);
        try {
            const { publisher, text, sha, files } = await readPost(post);
            let parsed;
            try {
                parsed = PostLib.parseMarkdown(text);
            } catch (e) {
                throw new Publisher.PublishError(`${e.message} 이 글은 GitHub에서 직접 수정하세요.`);
            }
            const dir = post.path.slice(0, post.path.lastIndexOf('/') + 1);
            const loaded = await Promise.all(files.filter(file => file.path !== post.path).map(async file => {
                const name = file.path.slice(dir.length);
                return { name, sha: file.sha, dataUrl: `data:${mimeType(name)};base64,${await publisher.readBase64(file.sha)}` };
            }));

            resetForm();
            setEditing({
                path: post.path, sha, project: post.project, slug: parsed.slug, title: parsed.title,
                projectInfo: parsed.projectInfo, extraLines: parsed.extraLines, files
            });
            slugEdited = true;
            images = loaded;
            renderProjectOptions(post.project);
            el.title.value = parsed.title;
            el.date.value = parsed.date;
            el.slug.value = parsed.slug;
            el.tags.value = parsed.tags.join(', ');
            el.excerpt.value = parsed.excerpt;
            el.body.value = parsed.body;
            renderImages();
            const uploaded = images.some(image => image.name === parsed.mainImage);
            el.cover.value = uploaded || !parsed.mainImage ? parsed.mainImage : CUSTOM_COVER;
            el.coverPath.value = uploaded ? '' : parsed.mainImage;
            el.coverPath.hidden = el.cover.value !== CUSTOM_COVER;
            showMessages([], []);
            setStatus('', false);
            setManageStatus(`글 ${posts.length}개`, false);
            updatePreview();
            el.manager.open = false;
            el.editBanner.scrollIntoView({ block: 'start' });
        } catch (e) {
            setManageStatus(errorMessage(e, '글을 불러오지 못했습니다.'), true);
        } finally {
            setBusy(false);
        }
    }

    function cancelEdit() {
        if (!confirmDiscard()) return;
        resetForm();
        showMessages([], []);
        setStatus('', false);
    }

    async function deletePost(post) {
        if (!confirm(`"${post.title}" 글을 삭제할까요?\n글과 첨부 이미지가 함께 삭제됩니다.`)) return;
        setBusy(true);
        setManageStatus('삭제하는 중...', false);
        try {
            // 목록을 연 뒤 바뀐 글은 지우지 않도록 목록 시점의 sha를 그대로 넘긴다
            const text = await Publisher.create().readText(post.sha);
            let projectInfo = null;
            try {
                projectInfo = PostLib.readProjectInfo(text);
            } catch (e) {
                // 남은 글에 넘길 프로젝트 이름을 알 수 없으므로 중단한다
                throw new Publisher.PublishError(`${e.message} 이 글은 GitHub에서 직접 삭제하세요.`);
            }
            const result = await Publisher.create().remove({ ...post, projectInfo }, message => setManageStatus(message, false));
            if (editing && editing.path === post.path) resetForm();
            await refreshAfterCommit(result.treeSha, [post.path]);
            setManageStatus(`"${post.title}" 글을 삭제했습니다. 빌드·배포 후(보통 1~2분) 사이트에서 사라집니다.`, false);
            console.info('Deleted:', result.commitUrl);
        } catch (e) {
            setManageStatus(errorMessage(e, '삭제 중 오류가 발생했습니다.'), true);
        } finally {
            setBusy(false);
        }
    }

    // ---------- 초기화 ----------

    async function init() {
        if (initialized) return;
        initialized = true;

        Object.assign(el, {
            form: $('post-form'), project: $('field-project'), title: $('field-title'),
            newProjectBox: $('new-project-box'), newProjectSlug: $('field-project-slug'),
            newProjectTitle: $('field-project-title'), newProjectDescription: $('field-project-description'),
            date: $('field-date'), slug: $('field-slug'), tags: $('field-tags'),
            excerpt: $('field-excerpt'), body: $('field-body'),
            imageInput: $('image-input'), imageList: $('image-list'),
            cover: $('field-cover'), coverPath: $('field-cover-path'),
            messages: $('validation-messages'), publish: $('publish-button'),
            status: $('publish-status'), preview: $('preview-frame'),
            manager: $('post-manager'), manageList: $('manage-list'),
            manageStatus: $('manage-status'), manageRefresh: $('manage-refresh'),
            editBanner: $('edit-banner'), editTitle: $('edit-title'), editCancel: $('edit-cancel')
        });

        await loadProjects();
        el.date.value = PostLib.formatDate(new Date());
        renderImages();
        refreshSlugSuggestion();
        updatePreview();

        el.project.addEventListener('change', () => {
            updateNewProjectBox();
            refreshSlugSuggestion();
        });
        el.date.addEventListener('change', refreshSlugSuggestion);
        el.slug.addEventListener('input', () => { slugEdited = true; });
        el.cover.addEventListener('change', () => {
            el.coverPath.hidden = el.cover.value !== CUSTOM_COVER;
            schedulePreview();
        });
        el.form.addEventListener('input', () => { dirty = true; });
        [el.title, el.body].forEach(input => input.addEventListener('input', schedulePreview));
        el.imageInput.addEventListener('change', () => addImages(Array.from(el.imageInput.files)));
        MdToolbar.init($('md-toolbar'), el.body);
        const bodyImageInput = $('body-image-input');
        $('body-image-button').addEventListener('click', () => bodyImageInput.click());
        bodyImageInput.addEventListener('change', async () => {
            const names = await addImages(Array.from(bodyImageInput.files));
            bodyImageInput.value = '';
            if (names.length > 0) insertImages(names);
        });
        el.form.addEventListener('submit', onSubmit);

        window.addEventListener('beforeunload', (e) => {
            if (dirty) {
                e.preventDefault();
                e.returnValue = '';
            }
        });

        el.manageRefresh.addEventListener('click', refreshPosts);
        el.editCancel.addEventListener('click', cancelEdit);
        await refreshPosts();
    }

    return { init };
})();
