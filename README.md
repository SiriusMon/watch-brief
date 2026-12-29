# DAILY WATCH BRIEF

평일(월~금) 아침 출근 전에 **시계 신제품(마이크로브랜드 포함)**과 **오늘의 추천 시계 1개**를 자동으로 수집·큐레이션해서 날짜별 아카이브 웹 페이지로 쌓아두는 개인 워치 매거진입니다.

PC가 꺼져 있어도 **GitHub Actions**가 매일 아침 자동으로 실행되어 **GitHub Pages**에 발행합니다.

---

## 현재 반영된 취향 설정 (`scripts/preferences.md`)
- **예산**: 1,000만 원 이하 (마이크로브랜드 ~ 엔트리/미드레인지 메이저 폭넓게 포함)
- **사이즈**: 기본 41mm 이하 (세이코 터틀 등 아이코닉/쿠션 케이스 최대 43mm 예외 허용)
- **드림워치 기준**: 롤렉스 익스플로러 (균형감, 실용성, GADA·툴 감성 중심)
- **장르**: 툴, 밀리터리, 다이버, 크로노그래프, 스포츠스틸, 드레스, GMT 환영 / **정통 파일럿(플리거) 제외**

> 취향이 바뀌거나 RSS 소스를 추가하고 싶으면 `scripts/preferences.md` 또는 `scripts/sources.json`만 수정해서 커밋하면 다음 날 아침부터 바로 반영됩니다.

---

## 5분 설정 가이드 (GitHub 배포)

### 1. Gemini API 키 발급 (무료)
1. [Google AI Studio](https://aistudio.google.com/apikey) 접속 후 Google 계정으로 로그인
2. **Create API key** 클릭 후 발급된 키 복사 (평일 하루 1회 호출이라 무료 티어로 충분합니다)

### 2. GitHub 레포지토리 생성 & 코드 올리기
1. GitHub에서 새 **Public** 레포지토리 생성 (예: `watch-brief` — 검색엔진 차단 `robots.txt` + `noindex`가 적용되어 검색에 노출되지 않습니다)
2. 이 폴더에서 터미널을 열고 푸시:
   ```bash
   git init -b main
   git add .
   git commit -m "init: daily watch brief"
   git remote add origin https://github.com/<내아이디>/watch-brief.git
   git push -u origin main
   ```

### 3. GitHub Secrets에 API 키 등록
1. GitHub 레포지토리 → **Settings** → **Secrets and variables** → **Actions**
2. **New repository secret** 클릭
   - Name: `GEMINI_API_KEY`
   - Secret: 1단계에서 복사한 키 붙여넣기 → **Add secret**

### 4. GitHub Pages 켜기
1. GitHub 레포지토리 → **Settings** → **Pages**
2. **Build and deployment** → Source: **Deploy from a branch**
3. Branch: **`main`**, Folder: **`/docs`** 선택 → **Save**
4. 1~2분 뒤 상단에 뜨는 주소(`https://<내아이디>.github.io/watch-brief/`)를 브라우저 즐겨찾기에 등록하세요!

### 5. 첫 실행 테스트 (수동 실행)
1. GitHub 레포지토리 상단 **Actions** 탭 → 왼쪽 **Daily Watch Brief** 클릭
2. 오른쪽 **Run workflow** 버튼 클릭 → **Run workflow**
3. 약 30~60초 뒤 완료되면 즐겨찾기 주소에서 오늘의 첫 호를 바로 확인하실 수 있습니다. (이후부터는 매주 월~금 오전 7:45~8:00 KST 사이에 자동 발행됩니다.)

---

## 로컬에서 미리보기 / 테스트
```bash
pip install -r requirements.txt

# 1) API 키 없이 실제 RSS 수집 + 레이아웃 미리보기 생성
python scripts/generate_brief.py --sample-without-llm

# 2) 실제 Gemini API로 테스트 생성
# PowerShell: $env:GEMINI_API_KEY="YOUR_KEY"
python scripts/generate_brief.py

# 3) 로컬 웹 서버로 확인 (http://localhost:8000)
python -m http.server 8000 --directory docs
```
