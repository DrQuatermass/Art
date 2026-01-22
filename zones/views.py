from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView
from django.shortcuts import get_object_or_404

from zones.models import ZoneObject
from zones.serializers import ZoneObjectSerializer, TelemetrySerializer


class ZoneObjectView(APIView):
    def get(self, request, gps_zone_id: int) -> Response:
        zone_object = get_object_or_404(ZoneObject, zone_id=gps_zone_id)
        serializer = ZoneObjectSerializer(zone_object)
        return Response(serializer.data, status=status.HTTP_200_OK)


class TelemetryView(APIView):
    def post(self, request) -> Response:
        serializer = TelemetrySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response({"status": "ok"}, status=status.HTTP_200_OK)
