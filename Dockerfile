# OpenTick in a container. The Rattle build makes one static x86-64 Linux executable
# with no libc, so the image holds that file and nothing else.
#
#   bazel build //crates/server:opentick
#   mkdir -p build && cp -L bazel-bin/crates/server/opentick build/opentick
#   docker build -t opentick .
#   docker run --rm -p 127.0.0.1:8080:8080 opentick   # then open http://localhost:8080
FROM scratch
COPY build/opentick /opentick
ENV OPENTICK_HOST=0.0.0.0 OPENTICK_PORT=8080
EXPOSE 8080
ENTRYPOINT ["/opentick"]
