---
title: "배포할 때 쿠키는 그대로인데 왜 로그인이 풀릴까"
description: "같은 쿠키를 받은 두 서버가 서로 다른 답을 내놓는 이유를 찾고, Redis에 저장한 세션을 새 버전에서도 읽을 수 있는지 확인합니다."
category: sre
level: 2
date: 2026-12-25
checked: 2026-12-25
tldr:
  - "로그인 정보를 한 서버의 메모리에만 두면 다른 서버는 쿠키로 같은 세션 ID를 받아도 누구의 요청인지 알 수 없습니다."
  - "Spring Session을 쓰는 두 서버가 같은 Redis에서 같은 키로 세션을 찾도록 설정합니다."
  - "두 버전이 번갈아 요청을 받는다면 어느 쪽이 저장한 로그인 정보든 다른 쪽에서 읽을 수 있어야 합니다."
tags: [세션, 쿠키, 롤링 배포, Spring Session, Redis, 자바 직렬화]
needs: [deploy-strategies, redis-expiry]
next: [proto-field, flag-stickiness]
sources:
  - { t: "Spring Session 4.2.0, Spring Boot에서 HttpSession을 Redis에 저장하기", u: "https://docs.spring.io/spring-session/reference/guides/boot-redis.html" }
  - { t: "Spring Session 4.2.0, Redis의 세션 키와 자바 직렬화", u: "https://docs.spring.io/spring-session/reference/configuration/redis.html" }
  - { t: "Spring Session 4.2.0 소스, RedisSessionRepository의 세션 조회", u: "https://github.com/spring-projects/spring-session/blob/4.2.0/spring-session-data-redis/src/main/java/org/springframework/session/data/redis/RedisSessionRepository.java#L137-L168" }
  - { t: "Jakarta Servlet 6.1, 요청에서 세션 ID와 세션을 얻는 방법", u: "https://jakarta.ee/specifications/servlet/6.1/apidocs/jakarta.servlet/jakarta/servlet/http/HttpServletRequest.html" }
  - { t: "자바 21, Serializable과 serialVersionUID가 다를 때의 예외", u: "https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/io/Serializable.html" }
---

쇼핑몰에 로그인해서 주문 내역을 열었습니다. 배송 조회를 누르니 다시 로그인하라는 화면이 뜹니다. 그런데 비밀번호를 넣지 않고 주문 내역을 새로 고치니 내 주문이 그대로 보입니다. 마침 쇼핑몰은 서버를 한 대씩 새 버전으로 바꾸는 중입니다.

## 같은 쿠키를 보냈는데 한쪽만 알아봅니다

내 PC에서 크롬 개발자 도구의 네트워크 탭을 엽니다. [로그 보존](https://developer.chrome.com/docs/devtools/network/reference#preserve-log)을 켜고 두 화면을 다시 엽니다. 배송 조회와 주문 내역 요청의 `Cookie` 헤더를 보니 같은 쿠키가 들어 있습니다.

이 쇼핑몰은 로그인에 성공하면 서버에 계정 이름을 기록합니다. 이렇게 여러 요청에 걸쳐 쓸 정보를 보관하는 곳이 세션입니다. 브라우저의 [쿠키](/posts/incognito/)에는 어느 세션을 찾을지 알려 주는 **세션 ID**가 들어 있습니다.

로그인과 주문 내역 조회는 서버 A가, 배송 조회는 서버 B가 맡았다고 해 봅니다.

```seq
title: 서버마다 자기 메모리에만 세션을 보관할 때
actors: [브라우저, 서버 A, 서버 B]
msgs:
  - { from: 브라우저, to: 서버 A, t: 로그인 }
  - { note: 메모리에 계정 이름 저장, at: 서버 A, tone: blue }
  - { from: 서버 A, to: 브라우저, t: 세션 ID가 든 쿠키 }
  - { from: 브라우저, to: 서버 B, t: 배송 조회, d: 쿠키에 세션 ID }
  - { note: 이 ID의 세션이 없음, at: 서버 B, tone: red }
  - { from: 서버 B, to: 브라우저, t: 로그인 화면, tone: red }
  - { from: 브라우저, to: 서버 A, t: 주문 내역 조회, d: 같은 쿠키 }
  - { from: 서버 A, to: 브라우저, t: 내 주문 내역, tone: green }
foot: B가 쿠키를 바꾸지 않았고 A의 세션은 아직 유효한 경우입니다.
```

한 사람의 요청을 계속 A로 보내면 당장은 문제가 드러나지 않습니다. 하지만 [롤링 배포](/posts/deploy-strategies/)로 A를 교체하면 A의 메모리에만 있던 로그인 정보도 사라집니다.

## 서버를 바꿔 가며 세션을 읽어 봅니다

같은 자바 앱을 두 번 띄워 A와 B로 씁니다. 로그인 절차는 생략하고 계정 이름을 저장하는 부분만 만듭니다. 자바 웹 앱에서는 `HttpSession`으로 세션에 값을 넣고 꺼냅니다.

내 리눅스 PC에 JDK 21과 curl을 준비합니다. [Spring Initializr](https://start.spring.io/)에서 Maven, Java, Spring Boot 4.2.1, Java 21을 고릅니다. 패키지 이름은 `com.example.demo`로 두고 Spring Web만 추가합니다. Generate를 눌러 받은 파일을 새 빈 폴더에 풉니다.

프로젝트의 `src/main/java/com/example/demo`에 `SessionController.java`를 만듭니다.

```java
package com.example.demo;

import java.io.Serializable;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import org.springframework.web.bind.annotation.*;

class Login implements Serializable {
    private static final long serialVersionUID = 1L;
    String name;
    Login(String name) { this.name = name; }
}

@RestController
public class SessionController {
    @PostMapping("/save")
    public String save(HttpSession session) {
        session.setAttribute("login", new Login("app"));
        return "saved\n";
    }

    @GetMapping("/me")
    public String me(HttpServletRequest request) {
        if (request.getRequestedSessionId() == null) return "no id\n";
        HttpSession session = request.getSession(false);
        if (session == null) return "no session\n";
        Login login = (Login) session.getAttribute("login");
        return login == null ? "no login\n" : login.name + "\n";
    }
}
```

`/save`는 계정 이름이 `app`인 객체를 세션에 넣습니다. `/me`는 요청에 세션 ID가 왔는지 먼저 봅니다. 그다음 [`getSession(false)`](https://jakarta.ee/specifications/servlet/6.1/apidocs/jakarta.servlet/jakarta/servlet/http/HttpServletRequest.html)로 기존 세션만 찾습니다. 세션이 없을 때 새로 만들면 원래 세션을 찾았는지 구별하기 어렵습니다.

프로젝트 폴더를 통째로 복사합니다. 원본을 A, 복사본을 B라고 하겠습니다. 내 PC에서 [포트](https://docs.spring.io/spring-boot/how-to/webserver.html) 8080과 8081이 비어 있는지 확인합니다. 두 프로젝트에서 각각 `mvnw`가 있는 폴더에 터미널을 엽니다. A에서 첫 줄을, B에서 둘째 줄을 실행해 [앱을 띄웁니다](https://docs.spring.io/spring-boot/maven-plugin/run.html).

```bash
SERVER_ADDRESS=localhost SERVER_PORT=8080 sh mvnw spring-boot:run
SERVER_ADDRESS=localhost SERVER_PORT=8081 sh mvnw spring-boot:run
```

내 PC의 세 번째 터미널에서 Bash를 열고 쿠키를 보관할 빈 폴더를 만듭니다.

```bash
work=$(mktemp -d) && cd "$work"
a=http://localhost:8080
b=http://localhost:8081
```

[curl의 `-c`](https://curl.se/docs/manpage.html#-c)로 쿠키를 저장하고 `-b`로 다시 보냅니다. 호스트와 경로 조건이 맞아서 [포트가 달라도](https://www.rfc-editor.org/rfc/rfc6265.html#section-8.5) 같은 쿠키를 보냅니다.

두 앱이 뜨면 세 번째 터미널에서 실행합니다. 출력은 서블릿 API와 위 코드에 따른 예시입니다.

```console
$ curl -sS -c local.cookies -d '' "$a/save"
saved
$ curl -sS -b local.cookies "$a/me"
app
$ curl -sS -b local.cookies "$b/me"
no session
```

마지막 줄이 `no id`라면 B에 쿠키가 갔는지부터 확인합니다. 여기서는 `no session`입니다. **B도 ID를 받았지만 그 ID로 세션을 찾지 못했습니다.**

## 두 서버가 같은 Redis에서 찾게 합니다

내 PC의 `localhost:6379`에 두 앱만 쓸 빈 [시험용 Redis](https://redis.io/docs/latest/operate/oss_and_stack/install/install-redis/install-redis-on-linux/)를 띄우고, `Ctrl+C`로 두 앱을 멈춥니다. A와 B의 `pom.xml`에서 `<dependencies>` 안에 [공식 가이드의 의존성](https://docs.spring.io/spring-session/reference/guides/boot-redis.html)을 추가합니다.

```xml
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-session-data-redis</artifactId>
</dependency>
```

[Spring Boot 4.2.1](https://github.com/spring-projects/spring-boot/blob/v4.2.1/platform/spring-boot-dependencies/build.gradle#L2977)에서 사용하는 Spring Session 버전은 4.2.0입니다. 이제 앱의 `HttpSession` 코드를 그대로 두어도 Spring Session이 세션 값을 Redis에 저장합니다. 기본 세션 쿠키 이름은 `SESSION`입니다.

두 프로젝트의 `src/main/resources/application.properties`에 다음 설정을 추가합니다. [공식 문서](https://docs.spring.io/spring-session/reference/configuration/redis.html)의 예시에서 세션 키 앞에 붙는 이름(`namespace`)을 `demo`로 바꿨습니다. 이 속성 이름은 [Spring Boot 4.0부터](https://github.com/spring-projects/spring-boot/wiki/Spring-Boot-4.0-Migration-Guide) `spring.session.data.redis`로 시작합니다.

```properties
spring.data.redis.host=localhost
spring.data.redis.port=6379
spring.session.data.redis.namespace=demo
```

두 앱은 `demo:sessions:` 뒤에 세션 ID를 붙여 키를 만듭니다. 같은 Redis 데이터베이스를 써도 앞부분이 다르면 서로 다른 키를 찾습니다.

```map
title: A가 Redis에 저장한 세션을 B가 읽는 경우
size: [11, 5]
nodes:
  - { id: client, x: 0, y: 1, w: 2.8, h: 3, t: 브라우저, d: 쿠키에 세션 ID, tone: blue }
  - { id: a, x: 4, y: 0, w: 2.4, h: 1.8, t: 서버 A, d: 로그인 정보 저장 }
  - { id: b, x: 4, y: 3.2, w: 2.4, h: 1.8, t: 서버 B, d: 같은 ID로 조회 }
  - { id: redis, x: 7.6, y: 1, w: 3.4, h: 3, t: 공용 Redis, d: 세션에 계정 이름 app, tone: green }
edges:
  - { from: a, to: client, tone: blue }
  - { from: client, to: b, tone: blue }
  - { from: a, to: redis }
  - { from: redis, to: b, tone: green }
foot: 두 서버가 같은 키를 쓰고 B가 아직 유효한 세션의 데이터를 읽을 수 있을 때입니다.
```

> [!WARNING]
> 이 설정만으로 A의 메모리에 있던 세션이 Redis로 옮겨지지는 않습니다. 이 예에서는 사용자가 한 번 더 로그인해야 합니다.

내 PC의 A와 B 터미널에서 앞의 명령으로 두 앱을 다시 띄웁니다. 세 번째 터미널에서 A에 새 세션을 만들고 같은 순서로 조회합니다. 아래는 [Spring Session의 세션 조회 방식](https://docs.spring.io/spring-session/reference/configuration/redis.html)과 위 코드에 따른 응답 예시입니다.

```console
$ curl -sS -c shared.cookies -d '' "$a/save"
saved
$ curl -sS -b shared.cookies "$a/me"
app
$ curl -sS -b shared.cookies "$b/me"
app
```

## 세션을 찾고도 읽지 못할 때가 있습니다

B에서도 `app`이 나왔습니다. 이제 **A에서 받은 쿠키를 그대로 두고 B만 새 버전으로 바꿉니다.** B에서 다시 로그인하면 B가 직접 저장한 세션만 시험하게 됩니다.

Spring Session 4.2.0은 기본 설정에서 세션에 넣은 객체를 자바 직렬화 방식으로 저장합니다. 직렬화는 객체를 저장할 수 있게 바이트로 바꾸는 일입니다. 자바는 이 바이트를 다시 객체로 복원할 때 클래스의 버전 번호를 비교합니다. 위 코드에서 `Login`에 적은 `serialVersionUID`가 그 번호입니다.

내 PC에서 B를 멈춥니다. B의 `SessionController.java`에서 `String name;` 아래에 언어 설정을 담을 `String language = "ko";`를 추가합니다. 버전 번호도 `1L`에서 `2L`로 하나 올립니다.

B를 앞의 명령으로 다시 띄웁니다. [Redis 키가 만료되기 전에](/posts/redis-expiry/) 세 번째 터미널에서 `curl -sS -w '%{http_code}\n' -b shared.cookies "$b/me"`를 실행합니다. 앱이 처리하지 않은 예외라서 Spring Boot 기본 설정에서는 마지막 줄에 상태 코드 500이 찍힙니다.

B를 실행한 터미널에서 오류 원인을 확인합니다. 아래는 [OpenJDK 21 소스](https://github.com/openjdk/jdk21u/blob/jdk-21.0.13-ga/src/java.base/share/classes/java/io/ObjectStreamClass.java#L591-L599)의 예외 메시지에 두 버전 번호를 넣은 예입니다. 읽기 쉽도록 한 줄을 두 줄로 나눴습니다.

```text
java.io.InvalidClassException: com.example.demo.Login; local class incompatible:
stream classdesc serialVersionUID = 1, local class serialVersionUID = 2
```

앞의 1은 A가 저장한 객체에 붙은 번호이고 뒤의 2는 B가 쓰는 번호입니다. 이번에는 B가 Redis에서 데이터를 가져온 뒤 복원하다가 실패했습니다.

## 새 항목을 남겨 두고 양쪽에서 읽어 봅니다

이 예에서 계정 이름을 읽는 데 언어 설정은 필요 없습니다. B를 멈추고 `language`는 그대로 둔 채 `serialVersionUID`만 `1L`로 되돌립니다.

자바의 [직렬화 규칙](https://docs.oracle.com/en/java/javase/21/docs/specs/serialization/version.html#compatible-changes)에 따르면 B가 A의 객체를 읽을 때 `language`에는 `null`이 들어갑니다. A가 저장한 객체에는 이 항목이 없기 때문입니다. `"ko"`는 B가 새 객체를 만들 때 쓰는 값입니다. 반대로 A는 B의 객체에서 `language`를 건너뜁니다.

내 PC에서 B를 같은 명령으로 다시 띄웁니다. 세 번째 터미널에서 기존 쿠키로 B를 조회합니다. 이어서 B에서 새 세션을 만들고 A에서 읽습니다. 출력은 위 코드와 자바 직렬화 규칙을 따른 예시입니다.

```console
$ curl -sS -b shared.cookies "$b/me"
app
$ curl -sS -c reverse.cookies -d '' "$b/save"
saved
$ curl -sS -b reverse.cookies "$a/me"
app
```

클래스 구조가 자주 바뀐다면 자바 직렬화 대신 JSON으로 저장하는 방법도 있습니다. [Spring Session 문서](https://docs.spring.io/spring-session/reference/configuration/redis.html#serializing-session-using-json)대로 이름이 `springSessionDefaultRedisSerializer`인 `RedisSerializer` 빈을 등록하면 기본 직렬화기를 바꿉니다. 이미 Redis에 자바 직렬화로 저장된 세션은 새 형식으로 읽지 못하므로, 바꾸는 배포에서는 사용자가 다시 로그인한다고 봅니다.
