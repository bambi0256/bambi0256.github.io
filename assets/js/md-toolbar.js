// 본문 작성 도구줄: 버튼으로 Markdown 문법을 삽입·해제한다.
// 빌드(Python-Markdown)는 목록·표·코드 블록 앞뒤에 빈 줄이 필요하므로 함께 넣는다.

const MdToolbar = (() => {
    const LIST_PATTERN = /^(?:- |\d+\. |> )/;

    // 편집 결과: from~to 를 text 로 바꾸고, 바꾼 뒤 selectFrom~selectTo 를 선택한다 (모두 본문 전체 기준 위치)
    function edit(from, to, text, selectFrom, selectTo = selectFrom) {
        return { from, to, text, selectFrom, selectTo };
    }

    // 선택 영역이 걸친 줄 전체의 범위
    function lineRange(value, start, end) {
        const from = start === 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
        const last = end > start && value[end - 1] === '\n' ? end - 1 : end;
        const next = value.indexOf('\n', last);
        return { from, to: next < 0 ? value.length : next };
    }

    // 앞뒤로 빈 줄 하나가 생기도록 채울 줄바꿈
    function gapBefore(before) {
        if (before.trim() === '' || before.endsWith('\n\n')) return '';
        return before.endsWith('\n') ? '\n' : '\n\n';
    }

    function gapAfter(after) {
        if (after === '') return '\n';
        if (after.startsWith('\n\n') || after === '\n') return '';
        return after.startsWith('\n') ? '\n' : '\n\n';
    }

    // 굵게(**)·기울임(*)·코드(`): 선택 영역을 감싸거나, 이미 감싸져 있으면 푼다
    function wrap(value, start, end, mark, placeholder) {
        // 공백이 기호 안쪽에 붙으면 문법이 적용되지 않으므로 선택에서 제외한다
        while (start < end && /\s/.test(value[start])) start++;
        while (end > start && /\s/.test(value[end - 1])) end--;

        const char = mark[0];
        let left = 0;
        let right = 0;
        while (value[start - 1 - left] === char) left++;
        while (value[end + right] === char) right++;
        const count = Math.min(left, right);
        // '*' 개수: 1 기울임, 2 굵게, 3 둘 다
        const active = start < end && (mark === '*' ? count % 2 === 1 : count >= mark.length);
        const size = mark.length;
        const text = value.slice(start, end);
        if (active) return edit(start - size, end + size, text, start - size, end - size);

        const inner = text || placeholder;
        return edit(start, end, mark + inner + mark, start + size, start + size + inner.length);
    }

    // 선택한 줄들을 transform 으로 바꾼다. 선택이 없었으면 커서를 줄 끝에, 있었으면 바뀐 줄 전체를 선택
    function replaceLines(value, start, end, transform, spaced) {
        const { from, to } = lineRange(value, start, end);
        const lines = value.slice(from, to).split('\n');
        const text = transform(lines).join('\n');

        let before = '';
        let after = '';
        if (spaced(lines)) {
            const previous = value.slice(0, from).split('\n').slice(-2)[0];
            const next = value.slice(to + 1).split('\n')[0];
            if (from > 0 && previous.trim() && !LIST_PATTERN.test(previous)) before = '\n';
            if (next.trim() && !LIST_PATTERN.test(next)) after = '\n';
        }
        const begin = from + before.length;
        const finish = begin + text.length;
        return edit(from, to, before + text + after, start === end ? finish : begin, finish);
    }

    function heading(value, start, end, level) {
        const prefix = `${'#'.repeat(level)} `;
        return replaceLines(value, start, end, lines => {
            const targets = lines.filter(line => line.trim());
            const active = targets.length > 0 && targets.every(line => line.startsWith(prefix));
            return lines.map(line => {
                if (!line.trim() && lines.length > 1) return line;
                const content = line.replace(/^#{1,6}\s+/, '');
                return active ? content : prefix + content;
            });
        }, () => false);
    }

    // 목록·번호 목록·인용: pattern 은 이미 적용된 줄, prefix(순번) 는 붙일 기호
    function linePrefix(value, start, end, pattern, prefix) {
        const isActive = lines => {
            const targets = lines.filter(line => line.trim());
            return targets.length > 0 && targets.every(line => pattern.test(line));
        };
        return replaceLines(value, start, end, lines => {
            const active = isActive(lines);
            let number = 0;
            return lines.map(line => {
                if (!line.trim() && lines.length > 1) return line;
                const content = line.replace(LIST_PATTERN, '');
                return active ? content : prefix(++number) + content;
            });
        }, lines => !isActive(lines));
    }

    // 앞뒤에 빈 줄을 두고 블록을 넣는다. selectText 가 블록 안에 있으면 그 부분을 선택
    function block(value, start, end, text, selectText) {
        const before = gapBefore(value.slice(0, start));
        const after = gapAfter(value.slice(end));
        const begin = start + before.length;
        const index = selectText ? text.indexOf(selectText) : -1;
        return index < 0
            ? edit(start, end, before + text + after, begin + text.length + after.length)
            : edit(start, end, before + text + after, begin + index, begin + index + selectText.length);
    }

    function link(value, start, end) {
        const text = value.slice(start, end).trim();
        if (/^https?:\/\/\S+$/.test(text)) {
            return edit(start, end, `[링크 텍스트](${text})`, start + 1, start + 1 + '링크 텍스트'.length);
        }
        const label = text || '링크 텍스트';
        const urlStart = start + label.length + 3;
        return edit(start, end, `[${label}](https://)`, urlStart, urlStart + 'https://'.length);
    }

    const ACTIONS = {
        h1: (...range) => heading(...range, 1),
        h2: (...range) => heading(...range, 2),
        h3: (...range) => heading(...range, 3),
        bold: (...range) => wrap(...range, '**', '굵은 글씨'),
        italic: (...range) => wrap(...range, '*', '기울인 글씨'),
        code: (...range) => wrap(...range, '`', '코드'),
        ul: (...range) => linePrefix(...range, /^- /, () => '- '),
        ol: (...range) => linePrefix(...range, /^\d+\. /, number => `${number}. `),
        quote: (...range) => linePrefix(...range, /^> /, () => '> '),
        codeblock: (value, start, end) => {
            const code = value.slice(start, end).replace(/^\n+|\n+$/g, '') || '코드';
            return block(value, start, end, `\`\`\`\n${code}\n\`\`\``, code);
        },
        // 선택한 글이 지워지지 않도록 선택 영역 뒤에 넣는다
        table: (value, start, end) => block(value, end, end,
            '| 제목 1 | 제목 2 |\n| --- | --- |\n| 내용 | 내용 |', '제목 1'),
        hr: (value, start, end) => block(value, end, end, '---'),
        link
    };

    // 본문에 반영. execCommand 를 써야 Ctrl+Z(실행 취소)가 유지된다.
    function apply(textarea, change) {
        const { scrollTop } = textarea;
        textarea.focus({ preventScroll: true });
        textarea.setSelectionRange(change.from, change.to);
        const command = change.text === '' ? 'delete' : 'insertText';
        const unchanged = change.from === change.to && change.text === '';
        if (!unchanged && !document.execCommand(command, false, change.text)) {
            textarea.setRangeText(change.text, change.from, change.to);
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }
        textarea.setSelectionRange(change.selectFrom, change.selectTo);
        textarea.scrollTop = scrollTop;
    }

    function insert(textarea, text) {
        const start = textarea.selectionStart;
        apply(textarea, edit(start, textarea.selectionEnd, text, start + text.length));
    }

    // toolbar 안의 [data-md] 버튼을 연결한다
    function init(toolbar, textarea) {
        toolbar.addEventListener('click', (e) => {
            const button = e.target.closest('[data-md]');
            if (!button) return;
            const { value, selectionStart, selectionEnd } = textarea;
            apply(textarea, ACTIONS[button.dataset.md](value, selectionStart, selectionEnd));
        });
    }

    return { ACTIONS, init, insert };
})();
