FROM busybox:1.36
ARG MESSAGE=one
COPY index.html /www/index.html
RUN echo "dockerfile-$MESSAGE" > /www/message.txt
EXPOSE 8080
CMD ["httpd", "-f", "-p", "8080", "-h", "/www"]
