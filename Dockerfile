FROM alpine:3.18

# alpine 版本
ARG VERSION=3.18
# apk 源地址
ARG ORIGIN=mirrors.ustc.edu.cn

WORKDIR /app

COPY ./LynkCoHelper/requirements.txt /app/LynkCoHelper/requirements.txt

EXPOSE 3000

RUN echo "https://${ORIGIN}/alpine/v${VERSION}/main" > /etc/apk/repositories && \
    echo "https://${ORIGIN}/alpine/v${VERSION}/community" >> /etc/apk/repositories && \
    apk update && \
    apk upgrade && \
    apk add --no-cache nodejs git python3 py3-pip github-cli && \
    apk add --no-cache --virtual .build-deps gcc musl-dev python3-dev libffi-dev openssl-dev make && \
    pip3 install --no-cache-dir --break-system-packages -i https://mirrors.aliyun.com/pypi/simple --timeout 120 --retries 5 -r /app/LynkCoHelper/requirements.txt && \
    apk del .build-deps && \
    rm -rf /tmp/* /root/.cache

COPY ./LynkCoHelper /app/LynkCoHelper
COPY ./server/index.js ./server/package.json /app/server/
COPY ./server/node_modules /app/server/node_modules

ENV HOST=0.0.0.0 \
    PORT=3000 \
    LYNKCO_REPO=wzxz/LynkCoHelper \
    PYTHONUNBUFFERED=1 \
    PYTHONUTF8=1

CMD ["node", "/app/server/index.js"]
