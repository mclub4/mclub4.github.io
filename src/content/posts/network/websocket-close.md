---
title: "배포할 때 웹소켓 접속자는 어떻게 옮길까"
description: "채팅 서버를 교체할 때 브라우저에서 종료 코드를 확인하고, 재접속하는 사이에 놓친 메시지를 찾아봅니다."
category: network
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "열린 웹소켓은 새 서버로 옮겨지지 않으므로 새 접속을 새 서버로 돌린 뒤 옛 연결을 닫고 앱에서 다시 접속합니다."
  - "Go의 `net/http`에서 `Hijack`으로 넘겨받은 연결은 `Shutdown`이 기다리지 않으므로 서버 프로그램이 따로 닫아야 합니다."
  - "재접속할 때 놓친 메시지를 복구하지 못하면 앱은 끊기기 직전에 받은 메시지 다음부터 저장해 둔 대화를 다시 읽습니다."
tags: [웹소켓, WebSocket, 재접속, Go, Socket.IO, 롤링 배포]
needs: [graceful-shutdown-502]
next: [session-rollout]
sources:
  - { t: "RFC 6455, 웹소켓 연결을 열고 닫는 절차와 종료 코드", u: "https://www.rfc-editor.org/rfc/rfc6455.html" }
  - { t: "WHATWG 웹소켓 표준, 브라우저가 알리는 연결 상태와 종료 코드", u: "https://websockets.spec.whatwg.org/#feedback-from-the-protocol" }
  - { t: "Go net/http, Server.Shutdown과 Hijacker", u: "https://pkg.go.dev/net/http#Server.Shutdown" }
  - { t: "Socket.IO 4.6.0에 추가된 연결 상태 복구", u: "https://socket.io/docs/v4/changelog/4.6.0" }
  - { t: "Socket.IO 연결 상태 복구의 조건과 저장 방식", u: "https://socket.io/docs/v4/connection-state-recovery/" }
---

채팅 서버를 교체하자 그 서버에 접속해 있던 사람들이 한꺼번에 채팅방에서 튕겼습니다. 다시 들어가니 친구가 보낸 “역 앞에서 만나요” 다음에 “도착했어요”가 보입니다. 그런데 친구가 기다리는 곳은 도서관 앞입니다. 중간에 보낸 “도서관으로 바꿀게요”가 빠졌습니다.

## 브라우저가 받은 종료 안내부터 봅니다

웹소켓은 한 번 연결을 열어 두고 양쪽에서 필요할 때마다 메시지를 주고받습니다. [새 요청이 옛 서버로 가지 않게 해도](/posts/graceful-shutdown-502/) 이미 열어 둔 연결은 옛 서버에 남습니다.

시험용 채팅 서버에 연결을 하나 더 엽니다. 로그인한 브라우저에서 주소만으로 웹소켓을 열고 유지할 수 있는 서버를 가정합니다.

내 PC에서 시험용 채팅 페이지에 로그인합니다. 예시 주소를 시험 서버의 웹소켓 주소로 바꾼 뒤 브라우저 개발자 도구의 콘솔에서 실행합니다.

```js
{
  const ws = new WebSocket("wss://chat.example.com/ws")
  ws.addEventListener("open", () => console.log("open"))
  ws.addEventListener("close", e => console.log(e.code, e.wasClean))
}
```

콘솔에 `open`이 찍히면 교체할 서버의 접속 기록에서 시험 계정으로 연 새 연결을 찾습니다. 시험 배포가 끝날 때까지 페이지를 열어 둡니다. 아래는 [웹소켓 표준](https://websockets.spec.whatwg.org/#feedback-from-the-protocol)에 따라 연결이 갑자기 끊겼을 때의 출력을 적은 예입니다.

```text
open
1006 false
```

웹소켓에서 주고받는 데이터의 한 단위를 프레임이라고 합니다. 연결을 닫겠다고 알릴 때는 `Close` 프레임을 보냅니다.

둘째 줄의 종료 코드 **`1006`은 브라우저가 `Close`를 받지 못했다는 뜻**입니다. 서버가 이 번호를 담아 보내지는 못합니다. 옆의 `false`는 정상적인 종료 절차를 마치지 못했다는 뜻입니다. 회선이 끊겨도 같은 값이 나오므로 배포 시각과 서버 종료 기록을 함께 봅니다.

## 옛 서버가 닫고 채팅 앱이 다시 엽니다

들어오는 연결을 여러 서버에 나눠 주는 장치가 로드밸런서입니다. 새 서버가 준비되면 로드밸런서가 새 접속을 그쪽으로만 보내는지 확인합니다. 그런 다음 옛 서버는 곧 종료한다는 뜻으로 `Close`에 코드 `1001`을 담아 보냅니다.

```seq
title: HTTP/1.1로 웹소켓을 다시 여는 예
actors: [채팅 앱, 옛 서버, 새 서버]
msgs:
  - { from: 옛 서버, to: 채팅 앱, t: 역 앞에서 만나요 }
  - { note: 새 접속은 새 서버로만 보냄 }
  - { from: 옛 서버, to: 채팅 앱, t: Close 1001, tone: orange }
  - { from: 채팅 앱, to: 옛 서버, t: Close 응답, dash: true }
  - { note: 옛 서버가 TCP 연결을 닫음 }
  - { gap: 친구가 “도서관으로 바꿀게요”를 보냄 }
  - { from: 채팅 앱, to: 새 서버, t: 새 연결로 웹소켓 전환 요청, tone: blue }
  - { from: 새 서버, to: 채팅 앱, t: 101 Switching Protocols, tone: green }
  - { note: 앱이 같은 방에 다시 입장 }
  - { from: 새 서버, to: 채팅 앱, t: 도착했어요 }
foot: 로드밸런서는 생략했습니다. 연결이 끊긴 동안 놓친 대화는 따로 받지 않은 경우입니다.
```

서버가 먼저 `Close`를 보내면 브라우저가 `Close`로 답합니다. 답을 받은 서버가 TCP 연결을 닫으면 웹소켓도 끝납니다. `1001`은 브라우저에 재접속을 지시하는 코드가 아닙니다.

브라우저의 `WebSocket`을 직접 쓴다면 채팅 앱에 재접속 코드를 넣습니다. 앱은 `close` 이벤트를 받았을 때 사용자가 아직 방에 있으면 같은 주소로 새 웹소켓을 엽니다. 재접속이 몰리지 않도록 [사용자마다 대기 시간을 달리합니다](/posts/retry-storm/).

그림에서 `101`은 새 서버가 HTTP에서 웹소켓으로 전환하겠다고 보낸 응답입니다. 여기까지 성공해도 새 서버는 사용자가 어느 방에 있었는지 모를 수 있습니다.

## Go의 Shutdown은 어디까지 기다릴까

Go 1.8에서 `net/http`에 `Server.Shutdown`이 추가됐습니다. 이 함수는 처리 중인 HTTP 요청이 끝나기를 기다립니다. 호출할 때 기한을 정했다면 그때까지만 기다립니다.

그런데 HTTP/1.1에서 웹소켓을 열 때 라이브러리가 `Hijack`을 호출하는 경우가 있습니다. 호출에 성공하면 라이브러리가 HTTP 서버에서 연결을 넘겨받아 직접 관리합니다. **`Shutdown`은 이렇게 넘긴 연결을 닫지도, 닫힐 때까지 기다리지도 않습니다**.

`Shutdown`이 돌아오자마자 프로그램이 끝나면 브라우저가 종료 안내를 못 받을 수 있습니다. 그래서 서버는 웹소켓을 열 때마다 목록에 넣고 닫히면 뺍니다. 종료를 시작하면 새 웹소켓을 받지 않고, 목록에 남은 연결에는 `Close`를 보냅니다. 그 뒤로는 그 연결에 채팅 메시지를 보내지 않습니다.

Go 1.9부터는 `RegisterOnShutdown`에 웹소켓 종료를 시작할 함수를 등록할 수 있습니다. [Go 소스](https://go.dev/src/net/http/server.go)를 보면 `Shutdown`은 등록한 함수를 `go f()`로 따로 실행합니다. 이 함수 안에서 기다려도 `Shutdown`은 먼저 끝날 수 있습니다.

그래서 등록한 함수는 종료 절차만 시작합니다. 서버의 `main` 함수에서 HTTP 요청이 끝나고 웹소켓 목록도 빌 때까지 기다립니다. 종료 기한이 지나도 응답이 없는 연결은 강제로 닫습니다.

아래는 Go 1.27.5와 웹소켓 라이브러리 [coder/websocket v1.8.17](https://github.com/coder/websocket/blob/v1.8.17/close.go#L87-L109)로 쓴 예입니다. `import`와 메시지를 주고받는 `chat` 함수는 뺐습니다.

```go
var (
	mu      sync.Mutex
	conns   = map[*websocket.Conn]bool{}
	closing bool
	wg      sync.WaitGroup
)

func handleWS(w http.ResponseWriter, r *http.Request) {
	wg.Add(1)
	defer wg.Done()
	c, err := websocket.Accept(w, r, nil) // 여기서 Hijack을 호출
	if err != nil {
		return
	}
	defer c.CloseNow()
	mu.Lock()
	conns[c] = true
	if closing { // 종료 안내를 돌린 뒤에 열린 연결
		go c.Close(websocket.StatusGoingAway, "server restart")
	}
	mu.Unlock()
	defer func() { mu.Lock(); delete(conns, c); mu.Unlock() }()
	chat(c) // 연결이 닫히면 돌아옴
}

func closeAll() { // RegisterOnShutdown에 등록하는 함수
	mu.Lock()
	defer mu.Unlock()
	closing = true
	for c := range conns {
		go c.Close(websocket.StatusGoingAway, "server restart")
	}
}

func main() {
	srv := &http.Server{Addr: ":8080", Handler: http.HandlerFunc(handleWS)}
	srv.RegisterOnShutdown(closeAll)
	go srv.ListenAndServe()

	sig, _ := signal.NotifyContext(context.Background(), syscall.SIGTERM)
	<-sig.Done()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if srv.Shutdown(ctx) == nil {
		go func() { wg.Wait(); cancel() }() // 웹소켓이 모두 닫히면 기다림을 끝냄
		<-ctx.Done()
	}
	mu.Lock()
	for c := range conns {
		c.CloseNow() // 30초 안에 닫히지 않은 연결
	}
	mu.Unlock()
}
```

`Close`는 `1001`을 담은 `Close` 프레임을 보낸 뒤 브라우저의 답을 최대 5초 기다리므로 연결마다 고루틴으로 실행합니다. `Shutdown`이 기한 안에 끝나면 `wg.Wait()`로 웹소켓 처리 함수가 모두 돌아오기를 기다립니다. 30초가 지나면 남은 연결을 `CloseNow`로 바로 닫습니다.

다음 시험 배포 전에 같은 페이지의 콘솔에서 앞의 코드를 다시 실행합니다. 이번에도 교체할 서버에 연결됐는지 확인합니다. 아래는 옛 서버가 `1001`을 보내고 양쪽이 종료 절차를 마쳤을 때의 [표준에 따른 출력 예](https://www.rfc-editor.org/rfc/rfc6455.html#section-7.1.4)입니다.

```text
open
1001 true
```

`true`는 옛 연결을 정상적으로 닫았다는 뜻입니다. 콘솔의 코드는 재접속하지 않습니다. 채팅 앱이 새 연결을 열었는지는 새 서버의 접속 기록에서 따로 확인합니다.

## 재접속하는 사이에 놓친 대화는 어디서 찾을까

친구가 약속 장소를 바꿨을 때는 아직 재접속이 끝나지 않았습니다. 새 서버가 빠진 대화를 보내려면 앱이 “역 앞에서 만나요”까지 받았다는 사실을 알아야 합니다.

앱과 서버가 모두 통신 라이브러리인 Socket.IO를 쓴다고 해 봅니다. Socket.IO 4.6.0부터 서버에서 연결 상태 복구(`connectionStateRecovery`)를 켤 수 있습니다. 일시적으로 연결이 끊겼을 때 쓰는 기능입니다. `socket.disconnect()`를 직접 호출해 끊은 경우는 복구 대상에서 빠집니다.

서버는 이전 접속 상태를 찾을 때 쓸 세션 ID를 앱에 줍니다. 복구용 메시지에는 순서상 위치를 나타내는 오프셋을 붙입니다. 앱은 이런 메시지를 적어도 하나 받아야 합니다. 다시 접속할 때 세션 ID와 마지막으로 받은 오프셋을 함께 보내기 때문입니다.

복구 기능을 켜면 세션과 메시지의 기본 보관 시간은 2분입니다. 그런데 기본 설정에서는 [서버 프로그램의 메모리](https://github.com/socketio/socket.io/blob/main/packages/socket.io-adapter/lib/in-memory-adapter.ts)에 보관합니다. **옛 서버가 꺼지면 곧바로 다시 접속해도 새 서버에는 이전 세션이 없습니다**.

서버를 교체할 때도 이 기능을 쓰려면 두 서버가 복구를 지원하는 저장소를 함께 써야 합니다. 새 서버는 보관 기한 안에 이전 세션과 마지막 오프셋을 찾아야 합니다. 그래야 그 뒤에 해당 방으로 보낸 메시지 중 저장소에 남은 내용을 다시 보낼 수 있습니다.

## 복구에 실패하면 대화 기록을 읽습니다

재접속 때 앱에서 `socket.recovered`가 `false`라면 이전 상태를 복구하지 못했습니다. 이때를 대비해 채팅 서버는 메시지마다 고유한 ID를 붙여 [데이터베이스에 저장](https://socket.io/docs/v4/delivery-guarantees/#from-server-to-client)합니다. 앱은 연결이 끊기기 직전에 받은 메시지의 ID를 기억해 둡니다.

시험 환경에서 두 서버가 대화 기록을 공유하고 접속 상태는 각자 메모리에 두도록 합니다. 시험 계정 둘로 옛 서버의 같은 방에 들어가 “역 앞에서 만나요”를 주고받습니다. 서버를 교체한 뒤 보내는 쪽만 먼저 새 서버에 접속해 “도서관으로 바꿀게요”를 보냅니다.

받는 쪽이 방에 다시 들어오면 마지막으로 “도착했어요”를 보냅니다. 받는 쪽 앱은 “역 앞에서 만나요”의 ID 다음부터 대화 기록을 요청합니다. “도착했어요”를 실시간으로도 받았다면 ID를 대조해 한 번만 표시합니다. 두 사람의 화면에 모두 아래 세 메시지가 이 순서로 한 번씩 보여야 합니다.

```text
역 앞에서 만나요
도서관으로 바꿀게요
도착했어요
```

“도서관으로 바꿀게요”가 빠지면 대화 기록을 요청하는 부분을, “도착했어요”가 두 번 보이면 ID 대조를 다시 봅니다.
