# One image, two jobs: refresh the data, and serve it.
#
# The data is NOT baked in. PoC-in-GitHub is committed to daily, so an image that
# carries the index is stale the day it is built and a refresh means a rebuild and
# a re-clone. The index lives in a named volume instead: `compose run update`
# refreshes it in minutes and the serving container is never rebuilt.
FROM alpine:3.21

# py3-yaml from the distro, not pip: three of the six sources publish YAML, and a
# hand-rolled parser for it silently produced ZERO capabilities for GTFOBins --
# `functions:` nests a mapping under a mapping and the hand parser dropped it.
RUN apk add --no-cache python3 py3-yaml git

WORKDIR /kb
COPY sources.tsv /kb/sources.tsv
COPY build/ /kb/build/
COPY server/ /kb/server/

ENV KB_DB=/data/kb.db KB_PORT=8777
VOLUME /data
EXPOSE 8777

# No HEALTHCHECK with curl in it: curl is 3 MB of image for one request that
# python can make with no dependency at all.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD python3 -c "import urllib.request,sys;\
sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8777/healthz',timeout=4).status==200 else 1)"

CMD ["python3", "/kb/server/app.py"]
