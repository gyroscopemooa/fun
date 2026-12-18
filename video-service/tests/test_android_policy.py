import http.client
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'container'))
import server


class AndroidVideoPolicyTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = patch.object(server,'ROOT',Path(self.temp.name))
        self.jobs = patch.object(server,'JOBS',{})
        self.perform = patch.object(server,'perform')
        self.root.start()
        self.jobs.start()
        self.perform_mock=self.perform.start()
        self.http = server.ThreadingHTTPServer(('127.0.0.1',0),server.Handler)
        self.thread = threading.Thread(target=self.http.serve_forever,daemon=True)
        self.thread.start()

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.thread.join()
        self.perform.stop()
        self.jobs.stop()
        self.root.stop()
        self.temp.cleanup()

    def request(self, method, path, app, body=None):
        client = http.client.HTTPConnection('127.0.0.1',self.http.server_port,timeout=3)
        try:
            client.request(method,path,json.dumps(body) if body else None,headers={
                'Content-Type':'application/json','X-Manytool-Client':'android' if app else 'web'})
            reply = client.getresponse()
            return reply.status,json.loads(reply.read())
        finally:
            client.close()

    def test_app_youtube_posts_are_rejected_before_job_creation(self):
        for platform,url in (
            ('youtube','https://www.youtube.com/watch?v=BaW_jenozKc'),
            ('youtube-shorts','https://www.youtube.com/shorts/BaW_jenozKc'),
            ('direct','https://r1.googlevideo.com/video.mp4')):
            status,_ = self.request('POST','/jobs',True,{'platform':platform,'url':url})
            self.assertEqual(status,403)
        self.assertEqual(server.JOBS,{})
        self.perform_mock.assert_not_called()

    def test_web_job_remains_available_to_web_not_app(self):
        status,body=self.request('POST','/jobs',False,{'platform':'youtube','url':'https://www.youtube.com/watch?v=BaW_jenozKc'})
        self.assertEqual(status,202)
        job='/jobs/'+body['id']
        self.assertEqual(self.request('GET',job,False)[0],200)
        self.assertEqual(self.request('GET',job,True)[0],403)
        self.assertEqual(self.request('GET',job+'/file',True)[0],403)

    def test_other_app_tool_can_create_and_read_its_job(self):
        status,body=self.request('POST','/jobs',True,{'platform':'direct','url':'https://example.com/own.mp4'})
        self.assertEqual(status,202)
        self.assertEqual(self.request('GET','/jobs/'+body['id'],True)[0],200)
